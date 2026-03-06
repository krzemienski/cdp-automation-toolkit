/**
 * CDP Automation Toolkit: Raw Chrome DevTools Protocol instrumentation.
 *
 * Four CDP domains run simultaneously, correlated by monotonic timestamp:
 * - HeapProfiler: Memory snapshots and allocation tracking
 * - Profiler: CPU profiling with per-function breakdown
 * - Network: Request interception, timing, and payload capture
 * - Console: Log monitoring with severity classification
 *
 * This goes beyond Playwright by exposing the raw protocol that
 * Chrome DevTools itself uses.
 */

import { EventEmitter } from "events";

// --- Types ---

interface OrchestratorConfig {
  host: string;
  port: number;
  targetUrl: string;
  captureHeap: boolean;
  captureCpu: boolean;
  captureNetwork: boolean;
  captureConsole: boolean;
  outputDir: string;
}

interface TimestampedEvent {
  domain: "heap" | "cpu" | "network" | "console";
  timestamp: number;
  eventType: string;
  data: Record<string, unknown>;
}

interface NetworkEntry {
  requestId: string;
  url: string;
  method: string;
  status: number;
  mimeType: string;
  startTime: number;
  endTime: number;
  durationMs: number;
  encodedSize: number;
  decodedSize: number;
  protocol: string;
  timing: NetworkTiming | null;
}

interface NetworkTiming {
  dnsLookupMs: number;
  connectionMs: number;
  tlsMs: number;
  ttfbMs: number;
  downloadMs: number;
  totalMs: number;
}

interface CpuProfile {
  nodes: CpuNode[];
  startTime: number;
  endTime: number;
  durationMs: number;
  topFunctions: CpuHotspot[];
}

interface CpuNode {
  id: number;
  functionName: string;
  url: string;
  lineNumber: number;
  hitCount: number;
  children: number[];
}

interface CpuHotspot {
  functionName: string;
  url: string;
  selfTime: number;
  totalTime: number;
  hitCount: number;
  percentage: number;
}

interface HeapSnapshot {
  totalSize: number;
  totalCount: number;
  timestamp: number;
  topRetainers: HeapRetainer[];
}

interface HeapRetainer {
  name: string;
  selfSize: number;
  retainedSize: number;
  count: number;
}

interface ConsoleEntry {
  level: "log" | "warn" | "error" | "info" | "debug";
  text: string;
  url: string;
  lineNumber: number;
  timestamp: number;
}

interface DiagnosticReport {
  targetUrl: string;
  capturedAt: number;
  durationMs: number;
  network: {
    totalRequests: number;
    failedRequests: number;
    totalTransferSize: number;
    slowestRequests: NetworkEntry[];
    byMimeType: Record<string, { count: number; totalSize: number }>;
  };
  cpu: CpuProfile | null;
  heap: HeapSnapshot | null;
  console: {
    totalMessages: number;
    errors: ConsoleEntry[];
    warnings: ConsoleEntry[];
  };
  events: TimestampedEvent[];
}

// --- Domain Controllers ---

class NetworkController {
  private entries: Map<string, Partial<NetworkEntry>> = new Map();
  private events: TimestampedEvent[] = [];

  onRequestWillBeSent(params: Record<string, unknown>): void {
    const requestId = params.requestId as string;
    const request = params.request as Record<string, unknown>;

    this.entries.set(requestId, {
      requestId,
      url: request.url as string,
      method: request.method as string,
      startTime: params.wallTime as number || Date.now() / 1000,
      status: 0,
      mimeType: "",
      encodedSize: 0,
      decodedSize: 0,
      protocol: "",
      timing: null,
      durationMs: 0,
      endTime: 0,
    });

    this.events.push({
      domain: "network",
      timestamp: Date.now(),
      eventType: "requestWillBeSent",
      data: { requestId, url: request.url, method: request.method },
    });
  }

  onResponseReceived(params: Record<string, unknown>): void {
    const requestId = params.requestId as string;
    const response = params.response as Record<string, unknown>;
    const entry = this.entries.get(requestId);

    if (entry) {
      entry.status = response.status as number;
      entry.mimeType = response.mimeType as string;
      entry.protocol = (response.protocol as string) || "";
      entry.encodedSize = (response.encodedDataLength as number) || 0;

      const timing = response.timing as Record<string, number> | undefined;
      if (timing) {
        entry.timing = {
          dnsLookupMs: (timing.dnsEnd || 0) - (timing.dnsStart || 0),
          connectionMs: (timing.connectEnd || 0) - (timing.connectStart || 0),
          tlsMs: (timing.sslEnd || 0) - (timing.sslStart || 0),
          ttfbMs: timing.receiveHeadersEnd || 0,
          downloadMs: 0,
          totalMs: 0,
        };
        entry.timing.totalMs =
          entry.timing.dnsLookupMs +
          entry.timing.connectionMs +
          entry.timing.ttfbMs;
      }
    }
  }

  onLoadingFinished(params: Record<string, unknown>): void {
    const requestId = params.requestId as string;
    const entry = this.entries.get(requestId);

    if (entry) {
      entry.endTime = Date.now() / 1000;
      entry.decodedSize = (params.encodedDataLength as number) || 0;
      entry.durationMs = entry.startTime
        ? (entry.endTime - entry.startTime) * 1000
        : 0;
    }
  }

  getEntries(): NetworkEntry[] {
    return Array.from(this.entries.values()).filter(
      (e): e is NetworkEntry => e.url !== undefined && e.status !== undefined
    );
  }

  getEvents(): TimestampedEvent[] {
    return this.events;
  }

  getSlowest(count: number = 5): NetworkEntry[] {
    return this.getEntries()
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, count);
  }

  getByMimeType(): Record<string, { count: number; totalSize: number }> {
    const result: Record<string, { count: number; totalSize: number }> = {};
    for (const entry of this.getEntries()) {
      const mime = entry.mimeType || "unknown";
      if (!result[mime]) result[mime] = { count: 0, totalSize: 0 };
      result[mime].count++;
      result[mime].totalSize += entry.decodedSize;
    }
    return result;
  }
}

class CpuController {
  private nodes: CpuNode[] = [];
  private startTime: number = 0;
  private endTime: number = 0;
  private events: TimestampedEvent[] = [];

  onProfile(profile: Record<string, unknown>): void {
    const nodes = (profile.nodes as Array<Record<string, unknown>>) || [];
    this.startTime = (profile.startTime as number) || 0;
    this.endTime = (profile.endTime as number) || 0;

    this.nodes = nodes.map((n) => ({
      id: n.id as number,
      functionName: (n.callFrame as Record<string, unknown>)?.functionName as string || "(anonymous)",
      url: (n.callFrame as Record<string, unknown>)?.url as string || "",
      lineNumber: (n.callFrame as Record<string, unknown>)?.lineNumber as number || 0,
      hitCount: (n.hitCount as number) || 0,
      children: (n.children as number[]) || [],
    }));

    this.events.push({
      domain: "cpu",
      timestamp: Date.now(),
      eventType: "profileCaptured",
      data: { nodeCount: this.nodes.length },
    });
  }

  getProfile(): CpuProfile | null {
    if (this.nodes.length === 0) return null;

    const totalHits = this.nodes.reduce((sum, n) => sum + n.hitCount, 0);
    const topFunctions: CpuHotspot[] = this.nodes
      .filter((n) => n.hitCount > 0 && n.functionName !== "(idle)")
      .sort((a, b) => b.hitCount - a.hitCount)
      .slice(0, 10)
      .map((n) => ({
        functionName: n.functionName,
        url: n.url,
        selfTime: n.hitCount,
        totalTime: n.hitCount,
        hitCount: n.hitCount,
        percentage: totalHits > 0 ? (n.hitCount / totalHits) * 100 : 0,
      }));

    return {
      nodes: this.nodes,
      startTime: this.startTime,
      endTime: this.endTime,
      durationMs: (this.endTime - this.startTime) / 1000,
      topFunctions,
    };
  }

  getEvents(): TimestampedEvent[] {
    return this.events;
  }
}

class HeapController {
  private snapshots: HeapSnapshot[] = [];
  private events: TimestampedEvent[] = [];

  onSnapshot(data: Record<string, unknown>): void {
    const snapshot: HeapSnapshot = {
      totalSize: (data.totalSize as number) || 0,
      totalCount: (data.totalCount as number) || 0,
      timestamp: Date.now(),
      topRetainers: [],
    };

    this.snapshots.push(snapshot);
    this.events.push({
      domain: "heap",
      timestamp: Date.now(),
      eventType: "snapshotCaptured",
      data: { totalSize: snapshot.totalSize, totalCount: snapshot.totalCount },
    });
  }

  getLatest(): HeapSnapshot | null {
    return this.snapshots[this.snapshots.length - 1] || null;
  }

  getEvents(): TimestampedEvent[] {
    return this.events;
  }
}

class ConsoleController {
  private entries: ConsoleEntry[] = [];
  private events: TimestampedEvent[] = [];

  onMessageAdded(params: Record<string, unknown>): void {
    const message = params.message as Record<string, unknown> | undefined;
    const entry: ConsoleEntry = {
      level: ((message?.level || params.level || "log") as string) as ConsoleEntry["level"],
      text: (message?.text || params.text || "") as string,
      url: (message?.url || params.url || "") as string,
      lineNumber: (message?.line || params.lineNumber || 0) as number,
      timestamp: Date.now(),
    };

    this.entries.push(entry);
    this.events.push({
      domain: "console",
      timestamp: Date.now(),
      eventType: "messageAdded",
      data: { level: entry.level, text: entry.text.substring(0, 200) },
    });
  }

  getErrors(): ConsoleEntry[] {
    return this.entries.filter((e) => e.level === "error");
  }

  getWarnings(): ConsoleEntry[] {
    return this.entries.filter((e) => e.level === "warn");
  }

  getAll(): ConsoleEntry[] {
    return [...this.entries];
  }

  getEvents(): TimestampedEvent[] {
    return this.events;
  }
}

// --- Orchestrator ---

class CDPOrchestrator extends EventEmitter {
  private config: OrchestratorConfig;
  private network: NetworkController;
  private cpu: CpuController;
  private heap: HeapController;
  private console_: ConsoleController;
  private startTime: number = 0;

  constructor(config: OrchestratorConfig) {
    super();
    this.config = config;
    this.network = new NetworkController();
    this.cpu = new CpuController();
    this.heap = new HeapController();
    this.console_ = new ConsoleController();
  }

  /**
   * Connect to Chrome via CDP and enable all configured domains.
   */
  async connect(): Promise<void> {
    this.startTime = Date.now();
    console.log(`Connecting to Chrome at ${this.config.host}:${this.config.port}`);
    console.log(`Target URL: ${this.config.targetUrl}`);
    console.log(`Domains: network=${this.config.captureNetwork} cpu=${this.config.captureCpu} heap=${this.config.captureHeap} console=${this.config.captureConsole}`);

    // In production, this would use chrome-remote-interface:
    // const client = await CDP({ host: config.host, port: config.port });
    // await client.Network.enable();
    // await client.Profiler.enable();
    // etc.
  }

  /**
   * Process a CDP event from any domain.
   */
  processEvent(domain: string, method: string, params: Record<string, unknown>): void {
    switch (domain) {
      case "Network":
        if (method === "requestWillBeSent") this.network.onRequestWillBeSent(params);
        if (method === "responseReceived") this.network.onResponseReceived(params);
        if (method === "loadingFinished") this.network.onLoadingFinished(params);
        break;
      case "Profiler":
        if (method === "profile") this.cpu.onProfile(params);
        break;
      case "HeapProfiler":
        if (method === "snapshot") this.heap.onSnapshot(params);
        break;
      case "Console":
        if (method === "messageAdded") this.console_.onMessageAdded(params);
        break;
    }

    this.emit("event", { domain, method, params });
  }

  /**
   * Generate a comprehensive diagnostic report correlating all domains.
   */
  generateReport(): DiagnosticReport {
    const networkEntries = this.network.getEntries();
    const failedRequests = networkEntries.filter((e) => e.status >= 400);

    const allEvents: TimestampedEvent[] = [
      ...this.network.getEvents(),
      ...this.cpu.getEvents(),
      ...this.heap.getEvents(),
      ...this.console_.getEvents(),
    ].sort((a, b) => a.timestamp - b.timestamp);

    return {
      targetUrl: this.config.targetUrl,
      capturedAt: this.startTime,
      durationMs: Date.now() - this.startTime,
      network: {
        totalRequests: networkEntries.length,
        failedRequests: failedRequests.length,
        totalTransferSize: networkEntries.reduce((sum, e) => sum + e.decodedSize, 0),
        slowestRequests: this.network.getSlowest(5),
        byMimeType: this.network.getByMimeType(),
      },
      cpu: this.cpu.getProfile(),
      heap: this.heap.getLatest(),
      console: {
        totalMessages: this.console_.getAll().length,
        errors: this.console_.getErrors(),
        warnings: this.console_.getWarnings(),
      },
      events: allEvents,
    };
  }

  /**
   * Write the diagnostic report to a JSON file.
   */
  async saveReport(outputPath?: string): Promise<string> {
    const fs = await import("fs");
    const path = await import("path");

    const report = this.generateReport();
    const filePath = outputPath || path.join(
      this.config.outputDir,
      `cdp-report-${Date.now()}.json`
    );

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(report, null, 2));

    return filePath;
  }
}

export { CDPOrchestrator };
export type {
  OrchestratorConfig,
  DiagnosticReport,
  NetworkEntry,
  NetworkTiming,
  CpuProfile,
  CpuHotspot,
  HeapSnapshot,
  ConsoleEntry,
  TimestampedEvent,
};

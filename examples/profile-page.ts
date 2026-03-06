/**
 * Example: Profile a web page using all four CDP domains.
 */

import { CDPOrchestrator, type OrchestratorConfig } from "../src/core";

async function main(): Promise<void> {
  const config: OrchestratorConfig = {
    host: "localhost",
    port: 9222,
    targetUrl: "https://example.com",
    captureHeap: true,
    captureCpu: true,
    captureNetwork: true,
    captureConsole: true,
    outputDir: "reports",
  };

  const orchestrator = new CDPOrchestrator(config);
  await orchestrator.connect();

  // Simulate CDP events (in production these come from the WebSocket)
  orchestrator.processEvent("Network", "requestWillBeSent", {
    requestId: "req-1",
    request: { url: "https://example.com", method: "GET" },
    wallTime: Date.now() / 1000,
  });

  orchestrator.processEvent("Network", "responseReceived", {
    requestId: "req-1",
    response: { status: 200, mimeType: "text/html", encodedDataLength: 4500 },
  });

  orchestrator.processEvent("Network", "loadingFinished", {
    requestId: "req-1",
    encodedDataLength: 4500,
  });

  orchestrator.processEvent("Console", "messageAdded", {
    message: { level: "error", text: "Uncaught TypeError: null reference", url: "app.js", line: 42 },
  });

  const report = orchestrator.generateReport();
  console.log("=== CDP Diagnostic Report ===");
  console.log(`Target: ${report.targetUrl}`);
  console.log(`Duration: ${report.durationMs}ms`);
  console.log(`Network: ${report.network.totalRequests} requests, ${report.network.failedRequests} failed`);
  console.log(`Console: ${report.console.totalMessages} messages, ${report.console.errors.length} errors`);
  console.log(`Events: ${report.events.length} total`);

  const filePath = await orchestrator.saveReport();
  console.log(`Report saved: ${filePath}`);
}

main().catch(console.error);

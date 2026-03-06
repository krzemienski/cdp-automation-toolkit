# CDP Automation Toolkit

Chrome DevTools Protocol automation framework for performance profiling, memory snapshots, and network interception at the protocol level.

## Overview

When Playwright's abstractions aren't enough, this toolkit provides direct CDP access to all four diagnostic domains simultaneously, correlated by monotonic timestamp into unified reports.

## Architecture

```mermaid
graph TD
    A[CDP Orchestrator] --> B[Network Controller]
    A --> C[CPU Controller]
    A --> D[Heap Controller]
    A --> E[Console Controller]

    B --> F[Request Interception]
    B --> G[Timing Analysis]
    C --> H[CPU Profiling]
    C --> I[Hotspot Detection]
    D --> J[Memory Snapshots]
    D --> K[Leak Detection]
    E --> L[Error Monitoring]

    F --> M[Diagnostic Report]
    G --> M
    H --> M
    I --> M
    J --> M
    K --> M
    L --> M
```

## Quick Start

```bash
npm install
npm run build

# Start Chrome with remote debugging
google-chrome --remote-debugging-port=9222

# Run profiling
node dist/index.js
```

## Usage

```typescript
import { CDPOrchestrator } from "cdp-automation-toolkit";

const orchestrator = new CDPOrchestrator({
  host: "localhost",
  port: 9222,
  targetUrl: "https://example.com",
  captureHeap: true,
  captureCpu: true,
  captureNetwork: true,
  captureConsole: true,
  outputDir: "reports",
});

await orchestrator.connect();
// ... navigate and interact ...
const report = orchestrator.generateReport();
await orchestrator.saveReport("report.json");
```

## CDP Domains

| Domain | Captures | Use Case |
|--------|----------|----------|
| Network | Requests, timing, payloads | Performance bottlenecks |
| Profiler | CPU samples, call stacks | Hot function detection |
| HeapProfiler | Memory snapshots | Leak identification |
| Console | Logs, errors, warnings | Runtime error monitoring |

## Part of the Agentic Development Series

Post #47 of "Agentic Development: 61 Lessons from 8,481 AI Coding Sessions" by Nick Krzemienski.

## License

MIT

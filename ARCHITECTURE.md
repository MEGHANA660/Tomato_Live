# Architecture
![Architecture](docs/architecture.png)
![Dispatch](docs/lld-dispatch.png)
![Data model](docs/lld-data.png)

## Trade-offs
- SSE checks for updates every second (simple, but more DB load)
- ETA uses straight-line distance
- One app process runs both API and worker
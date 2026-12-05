# PCB Stage 4: Signal Routing
Handled automatically by `auto_layout`. For targeted re-routing after moving/flipping parts, pass `reroute: true` on transform calls or call `route_net` / `autoroute` (`incremental: true`) + `fill_zones`.

import { handleMcp } from "@/lib/mcp";

// Read-only MCP endpoint for AI clients; bearer-token guarded in handleMcp, not by the session gate.
export const dynamic = "force-dynamic";
export const GET = handleMcp;
export const POST = handleMcp;
export const DELETE = handleMcp;

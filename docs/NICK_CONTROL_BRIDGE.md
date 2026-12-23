# Nick Control Bridge

The unified MCP can expose the five Nick Control tools while keeping Nick Control as a separate, independently hosted service. The Gemini video-analysis and TTS implementations remain local to this repository and are not replaced.

## Tools exposed by the unified connector

| Tool | Purpose |
| --- | --- |
| `send_notification` | Persists a notification and forwards it to Nick Control's configured WhatsApp adapter. |
| `request_approval` | Creates a persisted approval request. |
| `check_approval` | Reads the persisted approval status. |
| `get_pending_approvals` | Lists active pending approvals. |
| `get_system_status` | Reports Nick Control, Supabase, and WhatsApp adapter status. |

Nick Control Mission 001 uses a simulated WhatsApp adapter. A successful tool response can therefore report `delivery_status: "simulated"`; it must never be represented as an actual WhatsApp delivery. Approval handling uses request-and-poll: the Claude conversation must call `check_approval` later. It does not resume automatically after a WhatsApp reply.

## Configure the bridge

Before testing a Preview deployment, also make sure this Gemini MCP project has its existing `MCP_ACCESS_TOKEN` and `GEMINI_API_KEY` variables available in the **Preview** environment. They are currently Production-only. Keep them as sensitive/encrypted values and do not copy them into source control.

In the Vercel project for **this Gemini MCP**, add the following server-side Environment Variables. Start with the **Preview** environment.

- `NICK_CONTROL_MCP_URL`: the complete HTTPS URL of the Nick Control Preview endpoint, ending in `/api/mcp`.
- `NICK_CONTROL_MCP_BEARER_TOKEN`: the value of `MCP_BEARER_TOKEN` from the Nick Control project. This is a different secret from this project's `MCP_ACCESS_TOKEN`.
- `NICK_CONTROL_VERCEL_BYPASS`: only when the Nick Control Preview deployment has Vercel Deployment Protection enabled. Create a **Protection Bypass for Automation** token in the Nick Control Vercel project and store it here.

The bridge sends the Nick Control Bearer token in the `Authorization` header. When configured, it also sends the Vercel bypass token in `x-vercel-protection-bypass`. The request is server-to-server and deliberately omits the `Origin` header; Nick Control allows requests without Origin for remote MCP clients.

Do not paste any of these values into source files, GitHub, this repository's `.env.example`, or chat messages. Do not disable Deployment Protection just to make the bridge work.

After saving Preview variables, deploy this branch and test all seven tools. Only after Preview works should Production variables be configured with the Production Nick Control endpoint and the corresponding Production credentials.

## Failure handling and limits

- Missing or invalid configuration returns a safe tool error; it does not expose credentials.
- Upstream 401, 403, 429, timeout, and non-2xx responses are converted into concise bridge errors.
- The bridge has a 25-second upstream timeout, below Nick Control's configured Vercel function limit.
- The bridge forwards the fixed five tool names only. It does not accept arbitrary remote methods or user-supplied endpoint URLs.
- The upstream Nick Control service still enforces its own Bearer authentication, owner scope, Origin validation, rate limiting, database permissions, and audit logging.
- The remote WhatsApp adapter remains simulated until its real integration is implemented in Nick Control Mission 002.

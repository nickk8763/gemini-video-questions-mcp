import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { callNickControlTool, type NickControlToolName } from "./nick-control-client";

const notificationCategory = ["system", "alert", "reminder", "task", "info"] as const;
const notificationPriority = ["low", "normal", "high", "urgent"] as const;
const riskLevel = ["low", "medium", "high", "critical"] as const;

const sendNotificationInput = {
  title: z.string().trim().min(1).max(160).describe("Short notification headline (1-160 characters)."),
  message: z.string().trim().min(1).max(4000).describe("Notification body (1-4000 characters)."),
  category: z.enum(notificationCategory).describe("Notification category: system, alert, reminder, task, or info."),
  priority: z.enum(notificationPriority).describe("Delivery priority: low, normal, high, or urgent."),
};

const requestApprovalInput = {
  action_title: z.string().trim().min(1).max(160).describe("Short summary of the action requiring owner approval."),
  action_description: z.string().trim().min(1).max(4000).describe("Clear description of what will happen if approved."),
  risk_level: z.enum(riskLevel).describe("Risk classification: low, medium, high, or critical."),
  expiration_minutes: z.number().int().min(1).max(10080).describe("Minutes until automatic expiration (1-10080)."),
};

const checkApprovalInput = {
  approval_id: z.uuid().describe("UUID returned by request_approval."),
};

function bridgeError(toolName: NickControlToolName, error: unknown) {
  const message =
    error instanceof Error
      ? error.message
      : "Falha inesperada ao chamar o Nick Control.";

  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Falha na ferramenta ${toolName}: ${message}`,
      },
    ],
  };
}

async function forward(
  toolName: NickControlToolName,
  args: Record<string, unknown>,
) {
  try {
    return await callNickControlTool(toolName, args);
  } catch (error) {
    return bridgeError(toolName, error);
  }
}

/** Registra as cinco ferramentas remotas do Nick Control no MCP unificado. */
export function registerNickControlTools(server: McpServer): void {
  server.registerTool(
    "send_notification",
    {
      title: "Send WhatsApp Notification",
      description:
        "Persists a notification and dispatches it through Nick Control's configured WhatsApp adapter. In Mission 001 the adapter is simulated, so the result must never be described as a real WhatsApp delivery.",
      inputSchema: sendNotificationInput,
    },
    async (input) => forward("send_notification", input),
  );

  server.registerTool(
    "request_approval",
    {
      title: "Request Owner Approval",
      description:
        "Creates a pending approval in Nick Control and requests owner approval. Uses request-and-poll: call check_approval later; the conversation does not resume automatically.",
      inputSchema: requestApprovalInput,
    },
    async (input) => forward("request_approval", input),
  );

  server.registerTool(
    "check_approval",
    {
      title: "Check Owner Approval",
      description:
        "Returns the persisted status of an approval owned by the authenticated Nick Control owner. Expired pending requests are transitioned server-side.",
      inputSchema: checkApprovalInput,
    },
    async (input) => forward("check_approval", input),
  );

  server.registerTool(
    "get_pending_approvals",
    {
      title: "Get Pending Approvals",
      description:
        "Lists non-expired pending approval requests for the Nick Control owner. Stale requests are expired server-side first.",
      inputSchema: {},
    },
    async () => forward("get_pending_approvals", {}),
  );

  server.registerTool(
    "get_system_status",
    {
      title: "Get Nick Control System Status",
      description:
        "Returns Nick Control service health, Supabase connectivity, and the active WhatsApp adapter mode without exposing credentials.",
      inputSchema: {},
    },
    async () => forward("get_system_status", {}),
  );
}

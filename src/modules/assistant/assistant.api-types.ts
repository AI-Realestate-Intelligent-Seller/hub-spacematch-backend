// The few Messages API shapes the in-Node assistant uses. Declared here instead of imported from @anthropic-ai/sdk:
// Vercel's own TypeScript build resolves the SDK's type files differently from `tsc` here and failed on them
// ("no exported member 'Beta'"), so nothing in this module depends on the SDK's types.

export type TextBlock = { type: "text"; text: string };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
export type ToolResultBlock = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
/** Blocks the assistant stores and replays but never reads (thinking and the like). */
export type OtherBlock = { type: "thinking" | "redacted_thinking" | "server_tool_use" | "image" | "document" };
export type Block = TextBlock | ToolUseBlock | ToolResultBlock | OtherBlock;

export type Message = { role: "user" | "assistant"; content: string | Block[] };

export type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

export type ModelReply = { model?: string; content: Block[]; stop_reason: string | null; usage: Usage };

export type Tool = { name: string; description: string; input_schema: { type: "object"; [key: string]: unknown } };

/** The part of the SDK client the assistant calls. */
export type Client = { beta: { messages: { create(params: Record<string, unknown>): Promise<ModelReply> } } };

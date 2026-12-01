export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface FramePayload {
  parsed?: JsonValue;
  rawText?: string;
  format?: string;
}

export type DecodedPayload =
  { kind: "json"; value: JsonValue } | { kind: "text"; value: string };

export interface CapturedFrame extends FramePayload {
  socketId: number;
  messageId?: number;
  timestamp?: string;
  direction?: "sent" | "received";
  url?: string;
  overridden?: boolean;
  originalResultBody?: string;
}

export type SocketState =
  "CONNECTING" | "OPEN" | "CLOSING" | "CLOSED" | "UNKNOWN";

export interface SocketSummary {
  id: number;
  frameId: number;
  documentId: string | null;
  tabId: number;
  url: string;
  state: SocketState;
  createdAt: string;
  protocol: string;
  requestedProtocols: string;
  extensions: string;
  eventType: string;
  updatedAt: string;
  messageCount: number;
  lastMessageAt: string;
  overrideSourceMessageId?: number | null;
}

export interface SocketDetail extends Omit<SocketSummary, "lastMessageAt"> {
  lastMessageAt?: string;
  documentEnded?: boolean;
  readyState?: number;
  messages: CapturedFrame[];
}

type SocketEvent = Pick<SocketSummary, "id"> &
  Partial<
    Pick<
      SocketSummary,
      | "createdAt"
      | "eventType"
      | "extensions"
      | "overrideSourceMessageId"
      | "protocol"
      | "requestedProtocols"
      | "state"
      | "url"
    >
  > & { readyState?: number };

interface ResponseOverrideSource {
  socketId: number;
  callMessageId: number;
  resultMessageId: number;
}

interface ResponseOverrideCapture {
  tabId: number;
  frameId: number;
  documentId: string;
}

export interface ArmResponseOverrideCommand extends ResponseOverrideSource {
  type: "arm-response-override";
  /** JSON-encoded optional RESULT arguments and keyword arguments. */
  resultBody?: string;
  persistent?: true;
}

export type CaptureRequest =
  | { type: "get-sockets"; tabId: number }
  | { type: "get-response-override-status"; tabId: number }
  | {
      type: "set-response-override-enabled";
      tabId: number;
      token: string;
      enabled: boolean;
    }
  | {
      type: "update-response-override";
      tabId: number;
      token: string;
      resultBody: string;
    }
  | { type: "delete-response-override"; tabId: number; token: string }
  | {
      type: "get-socket-detail";
      tabId: number;
      socketId: number;
      frameId?: number;
      documentId?: string | null;
    }
  | { type: "clear-messages"; tabId: number }
  | (ArmResponseOverrideCommand & ResponseOverrideCapture)
  | (ResponseOverrideSource &
      ResponseOverrideCapture & { type: "get-saved-response-override" });

export type WorkerMessage =
  | CaptureRequest
  | { type: "get-reload-override" }
  | {
      type: "override-reload-readiness";
      token: string;
      ready: boolean;
      revision?: number;
    }
  | { type: "override-reload-consumed"; token: string }
  | { type: "ws-event"; payload: SocketEvent }
  | { type: "ws-message"; payload: CapturedFrame };

export interface ReloadOverrideRule {
  token: string;
  endpoint: string;
  procedure: string;
  topic: string | null;
  resultBody: string;
  persistent?: { enabled: boolean; revision: number };
}

export interface PendingOverrideStatus {
  state: "saved" | "waiting-socket" | "waiting-call" | "disabled";
  /** Present for persistent overrides that can be toggled or deleted in the panel. */
  token?: string;
  revision?: number;
  endpoint: string;
  procedure: string;
  topic: string | null;
}

export interface CaptureResponses {
  "get-sockets": { sockets: SocketSummary[] };
  "get-response-override-status": { overrides: PendingOverrideStatus[] };
  "set-response-override-enabled": { ok: boolean };
  "delete-response-override": { ok: boolean };
  "update-response-override": { ok: boolean };
  "get-socket-detail": { socket: SocketDetail | null };
  "clear-messages": { ok: boolean };
  "arm-response-override": { ok: boolean };
  "get-saved-response-override": {
    saved: { resultBody: string | null } | null;
    rule?: { token: string; resultBody: string };
  };
}

export type CapturePortRequest =
  { type: "subscribe"; tabId: number } | { type: "ping" };

export type CaptureUpdate =
  | { type: "capture-ready" }
  | {
      type: "capture-updated";
      connections: boolean;
      allMessages: boolean;
      socketKeys: string[];
    };

import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { getToken, setToken } from "../api/client";
import { useAuth } from "./AuthContext";

export type WsStatus = "connected" | "reconnecting" | "disconnected";

export interface WsMessage {
  type: string;
  payload?: any;
}

type WsListener = (msg: WsMessage) => void;

interface WebSocketContextValue {
  wsStatus: WsStatus;
  lastMessage: WsMessage | null;
  subscribe: (listener: WsListener) => () => void;
}

const WebSocketContext = createContext<WebSocketContextValue>({
  wsStatus: "disconnected",
  lastMessage: null,
  subscribe: () => () => {},
});

export const WebSocketProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const [wsStatus, setWsStatus] = useState<WsStatus>("disconnected");
  const [lastMessage, setLastMessage] = useState<WsMessage | null>(null);
  const listenersRef = useRef<Set<WsListener>>(new Set());

  useEffect(() => {
    const token = getToken();
    if (!token || !user) {
      setWsStatus("disconnected");
      return;
    }

    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let retryAttempt = 0;

    const connect = () => {
      if (cancelled) return;
      const currentToken = getToken();
      if (!currentToken) {
        setWsStatus("disconnected");
        return;
      }
      const configuredWsBase = (import.meta.env.VITE_WS_BASE_URL || "").replace(/\/$/, "");
      const configuredApiBase = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
      let wsBase = configuredWsBase;
      if (!wsBase && configuredApiBase) {
        wsBase = configuredApiBase.replace(/^http:/i, "ws:").replace(/^https:/i, "wss:");
      }
      if (!wsBase) {
        const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
        wsBase = `${proto}//${window.location.host}`;
      }
      const wsUrl = `${wsBase}/ws/fleet?token=${encodeURIComponent(currentToken)}`;
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
          if (cancelled) return;
          retryAttempt = 0;
          setWsStatus("connected");
          pingTimer = window.setInterval(() => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send("ping");
            }
          }, 25000);
        };
        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data) as WsMessage;
            setLastMessage(msg);
            listenersRef.current.forEach((fn) => fn(msg));
          } catch {
            // ignore non-JSON frames
          }
        };
        ws.onclose = (ev?: CloseEvent) => {
          if (pingTimer) {
            window.clearInterval(pingTimer);
            pingTimer = null;
          }
          if (cancelled) return;
          if (ev?.code === 1008) {
            setToken(null);
            setWsStatus("disconnected");
            window.dispatchEvent(new CustomEvent("sa-auth-expired"));
            return;
          }
          if (!getToken()) {
            setWsStatus("disconnected");
            return;
          }
          setWsStatus("reconnecting");
          const delayMs = Math.min(15000, 1000 * Math.pow(2, retryAttempt));
          retryAttempt += 1;
          reconnectTimer = window.setTimeout(connect, delayMs);
        };
        ws.onerror = () => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.close();
          }
        };
      } catch {
        setWsStatus("disconnected");
      }
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      if (ws) ws.close();
    };
  }, [user?.id]);

  const subscribe = (listener: WsListener) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  };

  return (
    <WebSocketContext.Provider value={{ wsStatus, lastMessage, subscribe }}>
      {children}
    </WebSocketContext.Provider>
  );
};

export function useWebSocket() {
  return useContext(WebSocketContext);
}

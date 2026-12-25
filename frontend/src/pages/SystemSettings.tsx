import React, { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { formatLabel, sanitizeDisplayText } from "../utils/displayFormat";

export const SystemSettings: React.FC = () => {
  const { hasRole } = useAuth();
  const [connectors, setConnectors] = useState<any[]>([]);
  const [endpointInputs, setEndpointInputs] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState<string | null>(null);

  const loadConnectors = async () => {
    const res = await apiRequest<any[]>("/api/connectors");
    setConnectors(res);
  };

  useEffect(() => {
    loadConnectors();
  }, []);

  const handleSaveConnector = async (id: number) => {
    const url = endpointInputs[id] || "";
    try {
      await apiRequest(`/api/connectors/${id}?endpoint_url=${encodeURIComponent(url)}`, {
        method: "PUT",
      });
      setMsg("Integration settings updated.");
      await loadConnectors();
    } catch (err: any) {
      setMsg(err.message);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-navy-900">External Integrations &amp; Telemetry Feeds</h2>
        <p className="text-xs text-slate-500">
          Configure external GPS telemetry feeds and Fleet Management System (FMS) integrations.
          Unconfigured integrations report awaiting configuration.
        </p>
      </div>

      {msg && <div className="p-3 rounded bg-teal-50 border border-teal-200 text-xs">{sanitizeDisplayText(msg)}</div>}

      <div className="space-y-4">
        {connectors.map((c) => (
          <div key={c.id} className="bg-white p-4 rounded-lg border border-slate-200 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <div className="font-bold text-navy-900">{sanitizeDisplayText(c.name)}</div>
              <span className={`px-2 py-0.5 rounded font-medium ${c.is_configured ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                {sanitizeDisplayText(c.status)}
              </span>
            </div>
            <div className="text-slate-500">Integration Type: <span className="font-medium text-navy-900">{formatLabel(c.connector_type)}</span></div>
            {hasRole("administrator") && (
              <div className="flex items-center gap-2 pt-2">
                <input
                  type="text"
                  placeholder={sanitizeDisplayText(c.endpoint_url) || "https://telemetry.mine-site.local/v1/positions"}
                  value={endpointInputs[c.id] ?? c.endpoint_url ?? ""}
                  onChange={(e) => setEndpointInputs({ ...endpointInputs, [c.id]: e.target.value })}
                  className="flex-1 border border-slate-300 rounded px-3 py-1.5"
                />
                <button
                  onClick={() => handleSaveConnector(c.id)}
                  className="px-3 py-1.5 rounded bg-navy-900 text-white font-medium"
                >
                  Save Connection
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

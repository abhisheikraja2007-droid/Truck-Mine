import React, { useEffect, useState } from "react";
import { apiRequest } from "../api/client";
import { formatAuditDetails, formatLabel } from "../utils/displayFormat";

export const AuditLogs: React.FC = () => {
  const [logs, setLogs] = useState<any[]>([]);

  useEffect(() => {
    apiRequest<any[]>("/api/audit-logs").then(setLogs);
  }, []);

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-bold text-navy-900">Operational Activity Log</h2>
      <div className="bg-white rounded-lg border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="p-3">Timestamp</th>
              <th className="p-3">User</th>
              <th className="p-3">Action</th>
              <th className="p-3">Resource</th>
              <th className="p-3">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {logs.map((l) => (
              <tr key={l.id}>
                <td className="p-3 text-slate-500">{new Date(l.created_at).toLocaleString()}</td>
                <td className="p-3 font-medium">{l.username ? formatLabel(l.username) : "System"}</td>
                <td className="p-3 font-semibold text-navy-900">{formatLabel(l.action)}</td>
                <td className="p-3">{formatLabel(l.resource_type)} {l.resource_id ? `#${l.resource_id}` : ""}</td>
                <td className="p-3 text-slate-600 text-[11px]">{formatAuditDetails(l.details)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

import React, { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiRequest } from "../api/client";

export const OptimizationAnalytics: React.FC = () => {
  const [waitTrends, setWaitTrends] = useState<any[]>([]);
  const [utilization, setUtilization] = useState<any>(null);

  useEffect(() => {
    Promise.all([
      apiRequest<any[]>("/api/analytics/waiting-time"),
      apiRequest<any>("/api/analytics/utilization"),
    ]).then(([w, u]) => {
      setWaitTrends(w);
      setUtilization(u);
    });
  }, []);

  return (
    <div className="space-y-6">
      <h2 className="text-lg font-bold text-navy-900">Fleet Stability &amp; Dispatch Analytics</h2>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="bg-white p-4 rounded-lg border border-slate-200">
          <div className="text-slate-500">Historical Assignments Preserved</div>
          <div className="text-2xl font-bold text-emerald-700">{utilization?.assignments_preserved_total ?? 0}</div>
        </div>
        <div className="bg-white p-4 rounded-lg border border-slate-200">
          <div className="text-slate-500">Historical Assignments Changed</div>
          <div className="text-2xl font-bold text-amber-700">{utilization?.assignment_changes_total ?? 0}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white p-4 rounded-lg border border-slate-200">
          <h3 className="text-sm font-semibold text-navy-900 mb-3">Assignment Changes per Dispatch Run</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={waitTrends}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="run_id" />
                <YAxis />
                <Tooltip />
                <Bar dataKey="assignments_changed_count" fill="#8C4716" radius={[6, 6, 0, 0]} name="Assignments Changed" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white p-4 rounded-lg border border-slate-200">
          <h3 className="text-sm font-semibold text-navy-900 mb-3">Trucks Assigned per Excavator</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={utilization?.excavators || []}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="excavator_code" />
                <YAxis />
                <Tooltip />
                <Bar dataKey="assigned_trucks" fill="#6F3710" radius={[6, 6, 0, 0]} name="Assigned Trucks" />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
};

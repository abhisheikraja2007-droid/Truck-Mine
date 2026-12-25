import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Activity, Lock, User } from "lucide-react";
import { useAuth } from "../context/AuthContext";

const QUICK_ROLES = [
  { label: "Administrator", username: "admin", password: "Admin@12345" },
  { label: "Fleet Manager", username: "manager", password: "Manager@12345" },
  { label: "Dispatcher", username: "dispatcher", password: "Dispatch@12345" },
  { label: "Viewer", username: "viewer", password: "Viewer@12345" },
  { label: "Driver (TRK-101)", username: "driver101", password: "Driver@12345" },
];

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(username, password);
      navigate("/");
    } catch (err: any) {
      setError(err.message || "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickLogin = async (u: string, p: string) => {
    setUsername(u);
    setPassword(p);
    setError(null);
    setSubmitting(true);
    try {
      await login(u, p);
      navigate("/");
    } catch (err: any) {
      setError(err.message || "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-cream-100 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-lg w-full max-w-md p-8 border border-cream-300">
        <div className="flex items-center gap-2.5 text-navy-900 mb-2">
          <div className="w-9 h-9 rounded-xl bg-terracotta-100 border border-terracotta-200 flex items-center justify-center text-terracotta-600">
            <Activity className="w-5 h-5" />
          </div>
          <span className="font-bold text-lg tracking-tight">Haulage Dispatch</span>
        </div>
        <h2 className="text-sm font-medium text-navy-600 mb-6">
          Open-Pit Mining Fleet Operations &amp; Dispatch Control
        </h2>

        {error && (
          <div className="mb-4 p-3 rounded bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Username</label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Password</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-teal-600"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-terracotta-600 hover:bg-terracotta-700 text-white font-semibold py-2.5 rounded-xl text-sm transition-colors disabled:opacity-60 shadow-sm"
          >
            {submitting ? "Authenticating..." : "Sign In"}
          </button>
        </form>

        <div className="mt-6 pt-4 border-t border-cream-300 space-y-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-navy-600">
            Quick Sign-In by Role
          </div>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_ROLES.map((role) => (
              <button
                key={role.username}
                type="button"
                disabled={submitting}
                onClick={() => handleQuickLogin(role.username, role.password)}
                className="px-2.5 py-1.5 rounded-lg bg-cream-100 hover:bg-cream-200 border border-cream-300 text-xs font-medium text-navy-900 transition-colors disabled:opacity-60"
              >
                {role.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

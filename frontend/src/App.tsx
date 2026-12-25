import React from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { AuthProvider, useAuth } from "./context/AuthContext";
import { WebSocketProvider } from "./context/WebSocketContext";
import { AuditLogs } from "./pages/AuditLogs";
import { CalibrationSettings } from "./pages/CalibrationSettings";
import { DisruptionCenter } from "./pages/DisruptionCenter";
import { DriverDashboard } from "./pages/DriverDashboard";
import { DynamicReallocation } from "./pages/DynamicReallocation";
import { ExcavatorManagement } from "./pages/ExcavatorManagement";
import { FuelProductivity } from "./pages/FuelProductivity";
import { LiveFleetMap } from "./pages/LiveFleetMap";
import { LoginPage } from "./pages/LoginPage";
import { OptimizationAnalytics } from "./pages/OptimizationAnalytics";
import { OverviewDashboard } from "./pages/OverviewDashboard";
import { ReportsPage } from "./pages/ReportsPage";
import { RoutePlanning } from "./pages/RoutePlanning";
import { SystemSettings } from "./pages/SystemSettings";
import { TrafficManagement } from "./pages/TrafficManagement";
import { TruckAllocation } from "./pages/TruckAllocation";
import { TruckManagement } from "./pages/TruckManagement";
import { UserManagement } from "./pages/UserManagement";

const OPERATOR_ROLES = ["administrator", "fleet_manager", "dispatcher", "viewer"];

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) return <div className="p-8 text-sm text-slate-500">Loading session...</div>;
  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

export const RoleRoute: React.FC<{
  allowedRoles: string[];
  children: React.ReactNode;
}> = ({ allowedRoles, children }) => {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (!allowedRoles.includes(user.role.name)) {
    return <Navigate to={user.role.name === "driver" ? "/driver" : "/"} replace />;
  }
  return <>{children}</>;
};

const HomeRedirect: React.FC = () => {
  const { user } = useAuth();
  if (user?.role.name === "driver") return <Navigate to="/driver" replace />;
  return <OverviewDashboard />;
};

export const AppRoutes: React.FC = () => (
  <Routes>
    <Route path="/login" element={<LoginPage />} />
    <Route
      path="/"
      element={
        <ProtectedRoute>
          <Layout />
        </ProtectedRoute>
      }
    >
      <Route index element={<HomeRedirect />} />
      <Route
        path="driver"
        element={
          <RoleRoute allowedRoles={["driver", "administrator", "fleet_manager", "dispatcher"]}>
            <DriverDashboard />
          </RoleRoute>
        }
      />
      <Route path="map" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><LiveFleetMap /></RoleRoute>} />
      <Route path="trucks" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><TruckManagement /></RoleRoute>} />
      <Route path="excavators" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><ExcavatorManagement /></RoleRoute>} />
      <Route path="allocation" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><TruckAllocation /></RoleRoute>} />
      <Route path="reallocation" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><DynamicReallocation /></RoleRoute>} />
      <Route path="traffic" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><TrafficManagement /></RoleRoute>} />
      <Route path="routes" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><RoutePlanning /></RoleRoute>} />
      <Route path="disruptions" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><DisruptionCenter /></RoleRoute>} />
      <Route path="analytics" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><OptimizationAnalytics /></RoleRoute>} />
      <Route path="fuel" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><FuelProductivity /></RoleRoute>} />
      <Route path="reports" element={<RoleRoute allowedRoles={OPERATOR_ROLES}><ReportsPage /></RoleRoute>} />
      <Route path="calibration" element={<RoleRoute allowedRoles={["administrator", "fleet_manager"]}><CalibrationSettings /></RoleRoute>} />
      <Route path="users" element={<RoleRoute allowedRoles={["administrator"]}><UserManagement /></RoleRoute>} />
      <Route path="audit" element={<RoleRoute allowedRoles={["administrator", "fleet_manager"]}><AuditLogs /></RoleRoute>} />
      <Route path="settings" element={<RoleRoute allowedRoles={["administrator"]}><SystemSettings /></RoleRoute>} />
    </Route>
  </Routes>
);

export default function App() {
  return (
    <AuthProvider>
      <WebSocketProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </WebSocketProvider>
    </AuthProvider>
  );
}

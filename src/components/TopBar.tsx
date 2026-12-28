import React from 'react';
import { Bell, BookOpen, RefreshCw, Settings, ShieldCheck, Volume2, VolumeX } from 'lucide-react';
import { relativeTime } from '../utils/format';

interface TopBarProps {
  isOnline: boolean;
  isRefreshing: boolean;
  lastSyncedAt: number | null;
  onRefresh: () => void;
  soundMuted: boolean;
  onToggleMute: () => void;
  alertCount: number;
  onOpenAlerts: () => void;
  onOpenDocs: () => void;
  onOpenSettings: () => void;
  onOpenAdmin: () => void;
  /** Marks the administration entry point when the session carries the role. */
  isAdmin: boolean;
  settingsDisabled: boolean;
}

const IconButton: React.FC<{
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  badge?: number;
  disabled?: boolean;
}> = ({ label, onClick, children, badge, disabled }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    title={label}
    aria-label={label}
    className="relative p-2 rounded-md text-ink-2 hover:text-ink hover:bg-tint transition-colors disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/30"
  >
    {children}
    {badge !== undefined && badge > 0 && (
      <span className="absolute top-0.5 right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-crit text-white text-[9px] font-semibold leading-[15px] text-center tabular-nums">
        {badge > 99 ? '99+' : badge}
      </span>
    )}
  </button>
);

export const TopBar: React.FC<TopBarProps> = ({
  isOnline,
  isRefreshing,
  lastSyncedAt,
  onRefresh,
  soundMuted,
  onToggleMute,
  alertCount,
  onOpenAlerts,
  onOpenDocs,
  onOpenSettings,
  onOpenAdmin,
  isAdmin,
  settingsDisabled,
}) => (
  <header className="shrink-0 bg-surface border-b border-hairline px-3 sm:px-4 h-14 flex items-center gap-3">
    <div className="flex-1 min-w-0 flex items-baseline gap-2.5">
      <h1 className="text-[15px] font-semibold tracking-tight text-ink truncate">
        Nivel y caudal de ríos
      </h1>
      <span className="text-[11px] text-ink-3 truncate hidden md:block">Red hidrológica de Loja</span>
    </div>

    <div className="shrink-0 flex items-center gap-0.5">
      {/* Connection state, spelled out rather than encoded in a colour alone. */}
      <span className="hidden xl:flex items-center gap-1.5 text-[11px] text-ink-3 mr-1.5 whitespace-nowrap">
        <span
          className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-ok' : 'bg-crit'}`}
          aria-hidden="true"
        />
        {isOnline ? `Sincronizado ${relativeTime(lastSyncedAt)}` : 'Sin conexión'}
      </span>

      <IconButton label="Actualizar ahora" onClick={onRefresh} disabled={isRefreshing}>
        <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`} />
      </IconButton>

      <IconButton
        label={soundMuted ? 'Activar sonido de alertas' : 'Silenciar alertas'}
        onClick={onToggleMute}
      >
        {soundMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
      </IconButton>

      <IconButton label="Alertas e incidentes" onClick={onOpenAlerts} badge={alertCount}>
        <Bell className="w-4 h-4" />
      </IconButton>

      <IconButton label="Manuales del sensor" onClick={onOpenDocs}>
        <BookOpen className="w-4 h-4" />
      </IconButton>

      <IconButton
        label="Configuración de la estación"
        onClick={onOpenSettings}
        disabled={settingsDisabled}
      >
        <Settings className="w-4 h-4" />
      </IconButton>

      <IconButton
        label={isAdmin ? 'Administración · sesión de administrador' : 'Administración'}
        onClick={onOpenAdmin}
      >
        <ShieldCheck className={`w-4 h-4 ${isAdmin ? 'text-ok' : ''}`} />
      </IconButton>
    </div>
  </header>
);

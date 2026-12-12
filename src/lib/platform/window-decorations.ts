import { isTauri, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { type as osType } from '@tauri-apps/plugin-os';

import { electronBridge, isElectron } from './electron';
import { isNativeMobile } from './os';

export function isTauriDesktop(): boolean {
  return isTauri() && !isNativeMobile();
}

export type TitleBarKind = 'desktop' | 'mac' | 'web';

export interface DesktopWindowSettings {
  closeToTray: boolean;
  minimizeToTray: boolean;
  showSystemTrayIcon: boolean;
  useCustomTitleBar: boolean;
  smoothScrolling: boolean;
}

export interface DesktopWindowState {
  trayAvailable: boolean;
}

export function supportsCustomTitleBar(): boolean {
  return isElectron();
}

function desktopOs(): 'macos' | 'windows' | 'linux' | null {
  const platform = electronBridge()?.platform;
  if (platform === undefined) return null;
  return platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : 'linux';
}

export function supportsTray(): boolean {
  if (isTauriDesktop() && (osType() === 'windows' || osType() === 'linux')) return true;
  const platform = electronBridge()?.platform;
  return platform === 'linux' || platform === 'freebsd' || platform === 'win32';
}

export function supportsSmoothScrollingToggle(): boolean {
  return isElectron();
}

export function customTitleBarDefault(): boolean {
  return desktopOs() === 'windows';
}

export function hardwareVideoEncodeDefault(): boolean {
  return desktopOs() !== 'linux';
}

export function titleBarKind(
  useCustomTitleBar: boolean,
  windowControlsOverlay: boolean = false
): TitleBarKind | null {
  if (windowControlsOverlay) return 'web';
  if (!useCustomTitleBar || !supportsCustomTitleBar()) return null;

  return desktopOs() === 'macos' ? 'mac' : 'desktop';
}

export function applyDesktopWindowSettings(
  settings: DesktopWindowSettings
): Promise<DesktopWindowState | null> {
  if (isTauriDesktop()) {
    return invoke('apply_window_settings', {
      close_to_tray: settings.closeToTray,
      show_system_tray_icon: settings.showSystemTrayIcon,
    }).then(() => ({ trayAvailable: supportsTray() }));
  }
  return electronBridge()?.applyWindowSettings(settings) ?? Promise.resolve(null);
}

export async function applyDesktopAutostart(enabled: boolean): Promise<void> {
  if (!isTauriDesktop()) return;
  const { disable, enable } = await import('@tauri-apps/plugin-autostart');
  if (enabled) await enable();
  else await disable();
}

export function minimizeWindow(): void {
  if (isTauriDesktop()) {
    void getCurrentWindow()
      .minimize()
      .catch((error: unknown) => console.debug('[sable window] minimize failed', error));
    return;
  }
  electronBridge()?.minimizeWindow();
}

export function toggleMaximizeWindow(): void {
  if (isTauriDesktop()) {
    void getCurrentWindow()
      .toggleMaximize()
      .catch((error: unknown) => console.debug('[sable window] maximize failed', error));
    return;
  }
  electronBridge()?.toggleMaximizeWindow();
}

export function closeWindow(): void {
  if (isTauriDesktop()) {
    void getCurrentWindow()
      .close()
      .catch((error: unknown) => console.debug('[sable window] close failed', error));
    return;
  }
  electronBridge()?.closeWindow();
}

export async function watchMaximized(onChange: (maximized: boolean) => void): Promise<() => void> {
  if (isTauriDesktop()) {
    const window = getCurrentWindow();
    onChange(await window.isMaximized());
    return window.onResizedChanged(() => {
      void window.isMaximized().then(onChange);
    });
  }
  const electron = electronBridge();
  if (!electron) return () => {};
  const stop = electron.onWindowMaximized(onChange);
  onChange(await electron.isWindowMaximized());
  return stop;
}

export function watchHiddenToTray(onHidden: () => void): () => void {
  if (isTauriDesktop()) {
    let unlisten: (() => void) | undefined;
    void listen('sable-window-hidden-to-tray', () => onHidden()).then((stop) => {
      unlisten = stop;
    });
    return () => unlisten?.();
  }
  return electronBridge()?.onWindowHiddenToTray(onHidden) ?? (() => {});
}

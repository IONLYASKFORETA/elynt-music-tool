import { app, BrowserWindow, Menu, nativeImage, Notification, Tray } from 'electron'
import type { Reminder } from '../shared/reminders'
import type { ReminderService } from './reminders'

/** How often the tray asks the reminder service what is due. Each reminder fires within this of its time. */
const TICK_MS = 60 * 1000

/**
 * The system tray (R10), Electron glue only: the rules live in shared/reminders and the log in
 * main/reminders. Closing the window hides it to the tray; Quit in the tray menu really quits.
 */
export interface AppTray {
  /** Shows a reminder as a Windows notification; clicking it opens the window. */
  notify(reminder: Reminder): void
  /** Starts the minute timer; reminders missed while the PC was off catch up on the first tick. */
  start(reminders: ReminderService): void
  stop(): void
}

export function createAppTray({ window, createWindow }: { window: () => BrowserWindow | null; createWindow: () => BrowserWindow }): AppTray {
  let quitting = false
  let timer: NodeJS.Timeout | null = null
  app.on('before-quit', () => {
    quitting = true
  })

  const show = (): void => {
    const win = window() ?? createWindow()
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }

  // Keep running in the tray: closing the window only hides it.
  app.on('browser-window-created', (_event, win) => {
    win.on('close', (event) => {
      if (quitting) return
      event.preventDefault()
      win.hide()
    })
  })

  const tray = new Tray(trayIcon())
  tray.setToolTip('Elynt Music Tool')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Elynt Music Tool', click: show },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() }
    ])
  )
  tray.on('click', show)

  return {
    notify(reminder) {
      if (!Notification.isSupported()) return
      const n = new Notification({ title: reminder.title, body: reminder.body })
      n.on('click', show)
      n.show()
    },
    start(reminders) {
      const tick = () => {
        try {
          reminders.tick()
        } catch (error) {
          console.error('Reminder check failed', error)
        }
      }
      tick()
      timer = setInterval(tick, TICK_MS)
    },
    stop() {
      if (timer) clearInterval(timer)
      tray.destroy()
    }
  }
}

/** A 16×16 violet dot, drawn in code because the app ships no icon file yet. */
function trayIcon(): Electron.NativeImage {
  const size = 16
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5)
      const alpha = Math.max(0, Math.min(1, 7.5 - d))
      const i = (y * size + x) * 4
      // BGRA
      pixels[i] = 0xf0
      pixels[i + 1] = 0x5a
      pixels[i + 2] = 0x8b
      pixels[i + 3] = Math.round(alpha * 255)
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size })
}

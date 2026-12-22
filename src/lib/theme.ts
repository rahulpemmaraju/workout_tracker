import { useState } from 'react'

export type Theme = 'light' | 'dark'

const KEY = 'wt.theme'
// Matches --page in index.css; used for the browser/status bar colour.
const BAR_COLOR: Record<Theme, string> = { light: '#fcf9ec', dark: '#000b45' }

/** Light unless the user picked dark. index.html applies this before React loads, to avoid a flash. */
export function storedTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

export function applyTheme(t: Theme) {
  document.documentElement.classList.toggle('dark', t === 'dark')
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', BAR_COLOR[t])
}

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(storedTheme)
  const setTheme = (t: Theme) => {
    setThemeState(t)
    applyTheme(t)
    try {
      localStorage.setItem(KEY, t)
    } catch {
      // private mode etc.: the choice just won't persist
    }
  }
  return { theme, setTheme, toggle: () => setTheme(theme === 'dark' ? 'light' : 'dark') }
}

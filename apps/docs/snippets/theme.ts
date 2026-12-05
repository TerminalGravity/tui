import { defaultTheme, runApp, text } from "tui"

runApp({
  theme: { ...defaultTheme, primary: { fg: "#ff5f00", bold: true } },
  view: (frame) => {
    text(frame, 0, 0, "Hello", frame.theme.primary)
  },
})

import { HOME_OG_LINES } from "@/lib/page-titles"
import { renderLabsOg } from "./labs-og"

export async function GET() {
  return renderLabsOg({
    product: "tui",
    title: HOME_OG_LINES,
  })
}

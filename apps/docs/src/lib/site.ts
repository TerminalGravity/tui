const configured = process.env.NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL

export const siteUrl = configured
  ? `https://${configured.replace(/^https?:\/\//, "")}`
  : "https://tui-sdk.dev"
export const siteName = "tui"
export const siteDescription =
  "Terminal apps, written in TypeScript and compiled to native executables with scriptc."

export function canonicalUrlFor(href: string): string {
  return `${siteUrl}${href === "/" ? "" : href}`
}

import { exampleFile, pickExamples } from "@/lib/examples"
import { readSource } from "./code"
import { Showcase } from "./showcase"

/**
 * The repository's examples in one window, running live, each with its source a click away.
 * `names` picks which, in the order given; without it, the first six.
 */
export async function Gallery({ names, rows = 40 }: { names?: string[]; rows?: number }) {
  const items = await Promise.all(
    pickExamples(names).map(async ({ name, label, hint }) => {
      const file = exampleFile(name) ?? `examples/${name}.ts`
      const lines = (await readSource(`../../${file}`)).split("\n").length
      return { name, label, hint, file, lines }
    }),
  )
  return <Showcase items={items} rows={rows} />
}

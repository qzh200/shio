import { expect, it } from "vitest";
import { cn } from "./utils";

it("cn merges conflicting tailwind classes", () => {
  expect(cn("p-2", "p-4", null, undefined, "text-sm")).toBe("p-4 text-sm");
});

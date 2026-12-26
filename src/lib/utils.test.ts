import { cn } from "./utils";

test("cn merges conflicting tailwind classes", () => {
  expect(cn("p-2", "p-4", false && "hidden", "text-sm")).toBe("p-4 text-sm");
});

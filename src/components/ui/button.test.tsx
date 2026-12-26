import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Button } from "./button";

test("Button renders children and handles click", async () => {
  const onClick = vi.fn();
  render(<Button onClick={onClick}>开始翻译</Button>);
  await userEvent.click(screen.getByRole("button", { name: "开始翻译" }));
  expect(onClick).toHaveBeenCalledTimes(1);
});

test("disabled Button does not fire click", async () => {
  const onClick = vi.fn();
  render(
    <Button disabled onClick={onClick}>
      开始翻译
    </Button>,
  );
  await userEvent.click(screen.getByRole("button", { name: "开始翻译" }));
  expect(onClick).not.toHaveBeenCalled();
});

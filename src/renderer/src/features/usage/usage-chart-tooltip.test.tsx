import { ChartTooltipContent } from "@marion/ui/chart";
import { render, screen } from "@solidjs/testing-library";
import { expect, it } from "vitest";

const formatValue = (value: number) => `$${value.toFixed(2)}`;

it("hides the tooltip on a date where every provider is zero", () => {
  render(() => (
    <ChartTooltipContent
      active
      label="2026-11-17"
      payload={[
        { dataKey: "claude", graphicalItemId: "bar-claude", value: 0 },
        { dataKey: "gemini", graphicalItemId: "bar-gemini", value: 0 },
      ]}
      formatValue={formatValue}
    />
  ));
  expect(screen.queryByRole("tooltip")).toBeNull();
});

it("lists only the providers that have a value on the hovered date", async () => {
  render(() => (
    <ChartTooltipContent
      active
      label="2026-11-18"
      payload={[
        { dataKey: "claude", graphicalItemId: "bar-claude", value: 0 },
        { dataKey: "gemini", graphicalItemId: "bar-gemini", value: 0.08 },
      ]}
      formatValue={formatValue}
    />
  ));
  const tooltip = await screen.findByRole("tooltip");
  expect(tooltip).toHaveTextContent("2026-11-18");
  expect(tooltip).toHaveTextContent("$0.08");
  expect(tooltip).not.toHaveTextContent("$0.00");
});

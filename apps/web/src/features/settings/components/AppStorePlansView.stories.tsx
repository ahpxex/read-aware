import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppError, ERR_APP_STORE_UNAVAILABLE } from "@read-aware/core";
import { AppStorePlansView } from "./AppStorePlansView";

/**
 * The App Store's plans on iPhone and iPad, with everything App Review asks of
 * a subscription: name, content, price and length, renewal, restoring, terms.
 */
const meta = {
  title: "Interface/Settings/AppStorePlansView",
  component: AppStorePlansView,
  parameters: { layout: "padded" },
  args: {
    prices: { status: "ready", prices: { sync: "$4.99", pro: "$19.99", max: "$49.99" } },
    current: "free",
    subscribed: false,
    suggested: null,
    work: null,
    onRetry: () => {},
    onPurchase: () => {},
    onRestore: () => {},
    onManage: () => {},
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-md">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof AppStorePlansView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Free: Story = {};

/** Opened by something only Pro answers, such as built-in AI. */
export const ProSuggested: Story = { args: { suggested: "pro" } };

/** A subscriber: another plan replaces the current one. */
export const Subscribed: Story = { args: { current: "sync", subscribed: true } };

/** Apple's sheet is up. */
export const Purchasing: Story = { args: { work: "sync" } };

export const Loading: Story = { args: { prices: { status: "loading" } } };

export const Unavailable: Story = {
  args: { prices: { status: "error", error: new AppError(ERR_APP_STORE_UNAVAILABLE, "no answer") } },
};

/** The storefront sells none of them yet; restoring still works. */
export const NotSoldHere: Story = { args: { prices: { status: "ready", prices: {} } } };

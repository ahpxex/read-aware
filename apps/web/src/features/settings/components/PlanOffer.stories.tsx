import type { Meta, StoryObj } from "@storybook/react-vite";
import { syncPlan } from "@read-aware/core";
import { accountInfo } from "@/features/sync/components/sync.fixtures";
import { planOffer, type PlanOffer as PlanOfferFacts } from "../lib/plan-value";
import { PlanOffer } from "./PlanOffer";

const MB = 1024 * 1024;

const offer = (facts: PlanOfferFacts | null): PlanOfferFacts => {
  if (!facts) throw new Error("story offer has no plan");
  return facts;
};

/**
 * The one way a plan is offered, wherever a reason for it is visible: the
 * moment's own line first (what happened, what still works), then the plan,
 * its monthly price in the reader's locale, what it adds over the account's
 * limits, and one button. Without a purchase route the facts stay alone.
 */
const meta = {
  title: "Interface/Settings/PlanOffer",
  component: PlanOffer,
  parameters: { layout: "padded" },
  args: {
    offer: offer(planOffer({ kind: "next-plan" }, accountInfo("free"), "web")),
    busy: false,
    onCheckout: () => {},
    onOpenPortal: () => {},
  },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-xl">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof PlanOffer>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The Account page's comparison: the next plan up, its price and checkout. */
export const NextPlan: Story = {};

/** The library space is full: what still works, then the plan with more room. */
export const StorageFull: Story = {
  args: {
    offer: offer(planOffer({ kind: "storage-full" }, accountInfo("free", { blobBytesUsed: 50 * MB }), "web")),
    lead: "Your library space is full. Reading, notes and downloads keep working; new books wait on this device until there's room.",
  },
};

/** A book too large for the plan: the plan that takes it. */
export const BookTooLarge: Story = {
  args: {
    offer: offer(planOffer({ kind: "book-too-large", bookBytes: 72 * MB }, accountInfo("free"), "web")),
    lead: "Some books are larger than your plan carries. They stay on this device and open here as usual.",
  },
};

/** AI settings without a key, on a plan without built-in AI. */
export const BuiltInAi: Story = {
  args: {
    offer: offer(planOffer({ kind: "built-in-ai" }, accountInfo("free"), "web")),
    lead: "Pro includes built-in AI — no key needed.",
  },
};

/** An account that already pays changes plans in the subscription portal. */
export const ThroughThePortal: Story = {
  args: {
    offer: offer(planOffer({ kind: "built-in-ai" }, accountInfo("sync"), "web")),
    lead: "Pro includes built-in AI — no key needed.",
  },
};

/** iPhone and iPad: the App Store's own prices are one step away. */
export const AppStore: Story = {
  args: { offer: offer(planOffer({ kind: "next-plan" }, accountInfo("free"), "app-store")) },
};

/** A plan bought on the website, seen on an iPhone: the facts, without a price or button. */
export const FactsOnly: Story = {
  args: { offer: offer(planOffer({ kind: "next-plan" }, accountInfo("sync"), "app-store")) },
};

/** A hand-off is running: the button waits. */
export const Busy: Story = {
  args: { busy: true },
};

/** A deployment that resolves Free to 1 GB is compared with that, not the catalog. */
export const AgainstTheAccountsOwnLimits: Story = {
  args: {
    offer: offer(
      planOffer(
        { kind: "next-plan" },
        accountInfo("free", { limits: { ...syncPlan("free").limits, maxAccountBlobBytes: 1024 * MB } }),
        "web",
      ),
    ),
  },
};

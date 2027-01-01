import { BookBookmark, Trash } from "@phosphor-icons/react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { IconButton } from "./IconButton";
import { ChoiceGroup } from "./ChoiceGroup";
import { ItemList } from "./ItemList";
import { Tag } from "./Tag";

const meta = {
  title: "Design System/Components/ItemList",
  component: ItemList,
} satisfies Meta<typeof ItemList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    children: (
      <>
        <ItemList.Item
          icon={<BookBookmark size={16} />}
          title="serendipity"
          subtitle="a happy accident"
          accessories={<Tag>Frankenstein</Tag>}
          onClick={() => undefined}
        />
        <ItemList.Item
          icon={<BookBookmark size={16} />}
          title="ineffable"
          subtitle="too great to be expressed in words"
          accessories={<Tag>The Waves</Tag>}
          onClick={() => undefined}
        />
      </>
    ),
  },
};

/**
 * Rows with their own controls: `actions` render beside the row's button, not
 * inside it, so the remove button is a separate tab stop and valid HTML.
 * Passive `accessories` (the tag) still sit inside the row.
 */
export const WithActions: Story = {
  args: {
    children: (
      <>
        <ItemList.Item
          icon={<BookBookmark size={16} />}
          title="serendipity"
          subtitle="the occurrence of events by chance in a happy way"
          accessories={<Tag>Frankenstein</Tag>}
          actions={<IconButton size="sm" icon={<Trash size={15} />} label="Remove serendipity" onClick={() => {}} />}
          onClick={() => {}}
          disclosure="none"
          selected
        />
        <ItemList.Item
          icon={<BookBookmark size={16} />}
          title="ephemeral"
          subtitle="lasting for a very short time"
          actions={<IconButton size="sm" icon={<Trash size={15} />} label="Remove ephemeral" onClick={() => {}} />}
          onClick={() => {}}
          disclosure="none"
        />
      </>
    ),
  },
};

/**
 * With `wrapAccessories`, accessories the title does not fit beside move to a
 * line of their own, so neither is cut: the same row in a short language and
 * in a long one.
 */
export const WrappingAccessories: Story = {
  args: {
    className: "w-72",
    children: (
      <>
        <ItemList.Item
          title="Mode"
          disclosure="none"
          wrapAccessories
          accessories={
            <ChoiceGroup
              ariaLabel="Mode"
              value="double"
              options={[
                { value: "scroll", label: "Scroll" },
                { value: "single", label: "Single" },
                { value: "double", label: "Double" },
              ]}
              onChange={() => {}}
            />
          }
        />
        <ItemList.Item
          title="Modalità di lettura"
          disclosure="none"
          wrapAccessories
          accessories={
            <ChoiceGroup
              ariaLabel="Modalità di lettura"
              value="double"
              options={[
                { value: "scroll", label: "Scorrimento" },
                { value: "single", label: "Pagina singola" },
                { value: "double", label: "Due pagine" },
              ]}
              onChange={() => {}}
            />
          }
        />
      </>
    ),
  },
};

/** A narrow column of short names to choose from: the rows stand close, and the chosen one is the dark one. */
export const Compact: Story = {
  args: {
    className: "w-52",
    children: (
      <>
        {[
          ["Reading", 4],
          ["Not started", 27],
          ["Finished", 11],
        ].map(([title, count]) => (
          <ItemList.Item
            key={title}
            density="compact"
            title={title}
            accessories={<span className="text-caption tabular-nums text-fg-muted">{count}</span>}
            selected={title === "Not started"}
            disclosure="none"
            onClick={() => undefined}
          />
        ))}
      </>
    ),
  },
};

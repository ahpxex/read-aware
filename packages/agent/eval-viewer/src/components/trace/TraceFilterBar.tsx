import { SearchField, Select } from "@read-aware/ui";
import { READING_BLOCKS } from "../../../../src/evals/trace-dataset";
import type { TraceDatasetListing } from "../../traces/api";
import { BLOCK_LABELS, SOURCE_FILTERS, STATE_FILTERS, type TraceFilter } from "../../traces/queue";

const BLOCK_OPTIONS = [
  { value: "all", label: "全部范围" },
  ...READING_BLOCKS.map((block) => ({ value: block, label: BLOCK_LABELS[block] })),
];

function datasetLabel(listing: TraceDatasetListing): string {
  const at = listing.exportedAt ? new Date(listing.exportedAt).toLocaleString("zh-CN") : listing.id;
  return `${at} · ${listing.traces} 条${listing.schemaVersion && listing.schemaVersion < 2 ? "（旧格式）" : ""}`;
}

export function TraceFilterBar({
  filter,
  onChange,
  datasets,
  datasetId,
  onDataset,
  search = false,
}: {
  filter: TraceFilter;
  onChange(filter: TraceFilter): void;
  datasets: TraceDatasetListing[];
  datasetId: string;
  onDataset(id: string): void;
  /** The list page searches; the annotating page keeps the bar short. */
  search?: boolean;
}) {
  return (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
      <Select
        ariaLabel="标注状态"
        variant="outlined"
        className="w-32"
        value={filter.state}
        options={STATE_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
        onChange={(value) => onChange({ ...filter, state: value as TraceFilter["state"] })}
      />
      <Select
        ariaLabel="来源"
        variant="outlined"
        className="w-32"
        value={filter.source}
        options={SOURCE_FILTERS.map((option) => ({ value: option.value, label: option.label }))}
        onChange={(value) => onChange({ ...filter, source: value as TraceFilter["source"] })}
      />
      <Select
        ariaLabel="阅读范围"
        variant="outlined"
        className="w-36"
        value={filter.block}
        options={BLOCK_OPTIONS}
        onChange={(value) => onChange({ ...filter, block: value as TraceFilter["block"] })}
      />
      {search && (
        <SearchField
          label="搜索问题、回答和备注"
          placeholder="搜索问题、回答和备注"
          size="sm"
          className="w-64"
          value={filter.query}
          onChange={(event) => onChange({ ...filter, query: event.target.value })}
        />
      )}
      {datasets.length > 1 && (
        <Select
          ariaLabel="数据集"
          variant="outlined"
          className="ml-auto w-64"
          value={datasetId}
          options={datasets.map((listing) => ({ value: listing.id, label: datasetLabel(listing) }))}
          onChange={onDataset}
        />
      )}
    </div>
  );
}

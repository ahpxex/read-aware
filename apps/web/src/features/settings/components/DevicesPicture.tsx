import { PicturedPage } from "./PicturedPage";

/** What an account is for, drawn small: a computer and a phone open on the same page, with the same mark on it. */
export function DevicesPicture() {
  return (
    <div aria-hidden="true" className="flex items-end justify-center gap-[7%] px-6 pt-8 pb-7">
      <span className="flex w-[46%] max-w-64 flex-col items-center">
        <span className="block aspect-16/10 w-full overflow-hidden rounded-surface border border-border-strong bg-plate">
          <PicturedPage className="px-[24%]" />
        </span>
        <span className="h-1.5 w-[112%] rounded-b-control bg-fg/25" />
      </span>
      <span className="block aspect-9/18 w-[15%] max-w-20 min-w-14 overflow-hidden rounded-surface border border-border-strong bg-plate">
        <PicturedPage className="px-[14%]" />
      </span>
    </div>
  );
}

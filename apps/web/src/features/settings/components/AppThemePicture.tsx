import type { SwatchColors } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { appThemeSwatch } from "../lib/app-theme-swatch";

/** An app theme, small: its paper with a title and two lines in its ink, both themes' for the one that follows the system. */
export function AppThemePicture({ theme }: { theme: Parameters<typeof appThemeSwatch>[0] }) {
  const { colors, alternate } = appThemeSwatch(theme);
  return (
    <>
      <Specimen colors={colors} />
      {alternate && <Specimen colors={alternate} className="[clip-path:inset(0_0_0_50%)]" />}
    </>
  );
}

function Specimen({ colors, className }: { colors: SwatchColors; className?: string }) {
  return (
    <span
      className={cn("absolute inset-0 flex flex-col justify-center gap-1.25 pl-[12%]", className)}
      style={{ backgroundColor: colors.background, color: colors.foreground }}
    >
      <span className="mb-0.5 font-serif text-lg leading-none">Aa</span>
      <span className="h-0.5 w-1/2 rounded-full bg-current opacity-30" />
      <span className="h-0.5 w-1/3 rounded-full bg-current opacity-30" />
    </span>
  );
}

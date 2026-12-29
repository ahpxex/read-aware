import { createLogger } from "@/platform/logger";
import { dominantColor, spineColor, type SpineColor } from "./cover-color";

const log = createLogger("stats");
/** Enough to tell what colors a cover has. */
const WIDTH = 24;
const HEIGHT = 36;

/** The spine color of the cover at `url`; null when it cannot be read, and the spine stays plain. */
export async function sampleCover(url: string): Promise<SpineColor | null> {
  try {
    const image = new Image();
    // The shell serves covers from an origin of its own, and allows them to be read.
    image.crossOrigin = "anonymous";
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, WIDTH, HEIGHT);
    const color = dominantColor(context.getImageData(0, 0, WIDTH, HEIGHT).data);
    return color && spineColor(color);
  } catch (error) {
    log.warn("reading the color of a cover failed", error);
    return null;
  }
}

import { logoPng } from "./logo-png.js";
import type { TerminalTheme } from "./format.js";

// Only the bundled public logo is sent as a PNG. User data, including
// comparison codes, must never be embedded in inline file transfers.
export function inlineLogo(protocol: "kitty" | "iterm", theme: TerminalTheme): string {
  const data = logoPng[theme];
  // In a typical 1:2 cell, 38 columns by 7 lines matches the 360:132 artwork.
  if (protocol === "iterm")
    return "\x1b]1337;File=inline=1;width=38;height=7;preserveAspectRatio=1:" + data + "\x07\r";

  // Kitty: direct PNG transmission, no disk paths or terminal replies. Each
  // base64 chunk must fit the 4096-byte limit, including on the last packet.
  let output = "";
  for (let i = 0; i < data.length; i += 4096) {
    const options = i === 0 ? "a=T,f=100,t=d,c=38,r=7," : "";
    const more = i + 4096 < data.length ? 1 : 0;
    output += "\x1b_G" + options + "q=2,m=" + more + ";" + data.slice(i, i + 4096) + "\x1b\\";
  }
  return output + "\r";
}

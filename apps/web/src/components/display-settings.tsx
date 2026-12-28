import { Button } from "@base-ui/react/button";
import { Popover } from "@base-ui/react/popover";
import { cn } from "@/lib/utils";
import {
  Monitor,
  Moon,
  RotateCcw,
  SlidersHorizontal,
  Sun,
} from "lucide-react";

export type ChatWidthPreset = "768" | "960" | "1152" | "1344" | "full";
export type ThemeMode = "dark" | "light" | "system";

export interface DisplaySettings {
  chatWidth: ChatWidthPreset;
  fontSize: number;
  theme: ThemeMode;
}

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  chatWidth: "960",
  fontSize: 14,
  theme: "dark",
};

const STORAGE_KEY = "squared-of-pi:display-settings";

const WIDTH_PRESETS: ReadonlyArray<{
  value: ChatWidthPreset;
  label: string;
  hint: string;
}> = [
  { value: "768", label: "紧凑", hint: "768px" },
  { value: "960", label: "标准", hint: "960px" },
  { value: "1152", label: "宽屏", hint: "1152px" },
  { value: "1344", label: "超宽", hint: "1344px" },
  { value: "full", label: "全宽", hint: "100%" },
];

const THEME_PRESETS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  icon: typeof Moon;
}> = [
  { value: "dark", label: "深色", icon: Moon },
  { value: "light", label: "浅色", icon: Sun },
  { value: "system", label: "跟随系统", icon: Monitor },
];

const FONT_SIZE_PRESETS = [13, 14, 15, 16, 18] as const;

export function resolveEffectiveTheme(mode: ThemeMode): "dark" | "light" {
  if (mode === "light" || mode === "dark") return mode;
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-color-scheme: light)").matches
  ) {
    return "light";
  }
  return "dark";
}

export function applyThemeToDocument(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  const effective = resolveEffectiveTheme(mode);
  document.documentElement.dataset.theme = effective;
  document.documentElement.style.colorScheme = effective;
}

export function loadDisplaySettings(): DisplaySettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DISPLAY_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<DisplaySettings>;
    const validWidth = WIDTH_PRESETS.some((p) => p.value === parsed.chatWidth)
      ? (parsed.chatWidth as ChatWidthPreset)
      : DEFAULT_DISPLAY_SETTINGS.chatWidth;
    const rawFont =
      typeof parsed.fontSize === "number" && Number.isFinite(parsed.fontSize)
        ? Math.round(parsed.fontSize)
        : DEFAULT_DISPLAY_SETTINGS.fontSize;
    const fontSize = Math.max(12, Math.min(20, rawFont));
    const validTheme = THEME_PRESETS.some((t) => t.value === parsed.theme)
      ? (parsed.theme as ThemeMode)
      : DEFAULT_DISPLAY_SETTINGS.theme;
    return { chatWidth: validWidth, fontSize, theme: validTheme };
  } catch {
    return DEFAULT_DISPLAY_SETTINGS;
  }
}

export function saveDisplaySettings(settings: DisplaySettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

export function getChatContainerMaxWidth(width: ChatWidthPreset): string {
  return width === "full" ? "100%" : `${width}px`;
}

export interface DisplaySettingsControlProps {
  settings: DisplaySettings;
  onChange: (next: DisplaySettings) => void;
}

export function DisplaySettingsControl({
  settings,
  onChange,
}: DisplaySettingsControlProps) {
  const isDefault =
    settings.chatWidth === DEFAULT_DISPLAY_SETTINGS.chatWidth &&
    settings.fontSize === DEFAULT_DISPLAY_SETTINGS.fontSize &&
    settings.theme === DEFAULT_DISPLAY_SETTINGS.theme;

  return (
    <Popover.Root>
      <Popover.Trigger
        title="调整主题、对话宽度与字体大小"
        className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
      >
        <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        <span>Aa</span>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={8}
          className="z-50"
        >
          <Popover.Popup className="w-80 rounded-2xl border border-zinc-800 bg-zinc-900 p-4 text-zinc-100 shadow-2xl">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-100">
                显示设置
              </span>
              <Button
                disabled={isDefault}
                onClick={() => onChange(DEFAULT_DISPLAY_SETTINGS)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
              >
                <RotateCcw className="h-3 w-3" />
                恢复默认
              </Button>
            </div>

            <div className="mt-3.5 space-y-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">外观主题</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {THEME_PRESETS.map((preset) => {
                    const Icon = preset.icon;
                    const active = settings.theme === preset.value;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() =>
                          onChange({ ...settings, theme: preset.value })
                        }
                        className={cn(
                          "inline-flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition",
                          active
                            ? "border-sky-500/80 bg-sky-950/60 text-sky-200"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                        )}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span>{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">对话宽度</span>
                  <span className="font-mono text-zinc-300">
                    {settings.chatWidth === "full"
                      ? "100%"
                      : `${settings.chatWidth}px`}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {WIDTH_PRESETS.map((preset) => {
                    const active = settings.chatWidth === preset.value;
                    return (
                      <button
                        key={preset.value}
                        type="button"
                        onClick={() =>
                          onChange({ ...settings, chatWidth: preset.value })
                        }
                        title={preset.hint}
                        className={cn(
                          "flex flex-col items-center rounded-lg border px-1 py-1.5 text-[11px] transition",
                          active
                            ? "border-sky-500/80 bg-sky-950/60 text-sky-200"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                        )}
                      >
                        <span className="font-medium">{preset.label}</span>
                        <span className="font-mono text-[9px] text-zinc-500">
                          {preset.hint}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between text-[11px]">
                  <span className="text-zinc-400">字体大小</span>
                  <span className="font-mono text-zinc-300">
                    {settings.fontSize}px
                  </span>
                </div>
                <input
                  type="range"
                  min={12}
                  max={20}
                  step={1}
                  value={settings.fontSize}
                  onChange={(e) =>
                    onChange({
                      ...settings,
                      fontSize: Number(e.target.value),
                    })
                  }
                  className="w-full accent-sky-400"
                />
                <div className="mt-2 flex items-center justify-between gap-1">
                  {FONT_SIZE_PRESETS.map((size) => {
                    const active = settings.fontSize === size;
                    return (
                      <button
                        key={size}
                        type="button"
                        onClick={() =>
                          onChange({ ...settings, fontSize: size })
                        }
                        className={cn(
                          "flex-1 rounded-md border py-1 font-mono text-[11px] transition",
                          active
                            ? "border-sky-500/80 bg-sky-950/60 text-sky-200"
                            : "border-zinc-800 bg-zinc-950/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                        )}
                      >
                        {size}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

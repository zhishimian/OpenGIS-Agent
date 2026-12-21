export const NORTH_STYLE_OPTIONS = [
  ["compass_star", "罗盘星"],
  ["sleek_needle", "细针"],
  ["chevron", "人字箭头"],
  ["line_arrow", "线形箭头"],
  ["none", "无"],
] as const;

export const SCALE_STYLE_OPTIONS = [
  ["cartographic", "单排分段"],
  ["double_box", "双排方格"],
  ["ticked", "线式刻度"],
  ["none", "无"],
] as const;

export const LABEL_LANGUAGE_OPTIONS = [
  ["随任务", "随任务"],
  ["中文", "中文"],
  ["英文", "英文"],
  ["中英双语", "中英双语"],
] as const;

export interface JournalCanvasPresetOption {
  id:
    | "auto"
    | "custom"
    | "nature_single"
    | "nature_double"
    | "elsevier_single"
    | "elsevier_1_5"
    | "elsevier_double"
    | "science_single"
    | "science_double"
    | "cn_journal"
    | "a4_landscape"
    | "ppt_16_9";
  label: string;
  width_mm?: number;
  height_mm?: number;
  /** If true, preserve current aspect ratio when applying width_mm. */
  keepAspect?: boolean;
}

export const JOURNAL_CANVAS_PRESETS: JournalCanvasPresetOption[] = [
  { id: "auto", label: "自适应（默认）" },
  { id: "nature_single", label: "Nature / Springer 单栏 (89 mm)", width_mm: 89, keepAspect: true },
  { id: "nature_double", label: "Nature / Springer 双栏 (183 mm)", width_mm: 183, keepAspect: true },
  { id: "elsevier_single", label: "Elsevier 单栏 (90 mm)", width_mm: 90, keepAspect: true },
  { id: "elsevier_1_5", label: "Elsevier 1.5 栏 (140 mm)", width_mm: 140, keepAspect: true },
  { id: "elsevier_double", label: "Elsevier 双栏 (190 mm)", width_mm: 190, keepAspect: true },
  { id: "science_single", label: "Science 单栏 (55 mm)", width_mm: 55, keepAspect: true },
  { id: "science_double", label: "Science 双栏 (120 mm)", width_mm: 120, keepAspect: true },
  { id: "cn_journal", label: "中文期刊 / 学位论文通栏 (150 mm)", width_mm: 150, keepAspect: true },
  { id: "a4_landscape", label: "A4 横版 (297×210 mm)", width_mm: 297, height_mm: 210 },
  { id: "ppt_16_9", label: "PPT 16:9 汇报 (254×143 mm)", width_mm: 254, height_mm: 143 },
];

import type { FigureItem, LayoutReview } from "../types/studio";

const reportText: Record<LayoutReview["status"], string> = {
  applied: "已应用调整",
  unchanged: "建议保留原稿",
  invalid: "建议不符合版面约束，已保留原稿",
  unavailable: "模型请求失败，已保留原稿",
  rejected: "调整未通过复检，已保留原稿",
  failed: "未完成排版，已保留原稿",
};

const names: Record<string, string> = {
  legend: "图例", title: "主标题", north_arrow: "指北针", scale_bar: "比例尺", colorbar: "色条",
};

function FirstPass({ report }: { report: LayoutReview }) {
  const applied = report.status === "applied";
  const changed = applied && Array.isArray(report.changed)
    ? report.changed.filter((key) => Object.hasOwn(names, key)).map((key) => names[key]).join("、") : "";
  const meta = [typeof report.model === "string" && report.model, report.preview ? "含缩略图" : report.preview === false && "仅摘要",
    typeof report.tokens === "number" && report.tokens.toLocaleString() + " Token"].filter(Boolean);
  return (
    <div className="space-y-1 text-[11px] leading-relaxed break-words">
      <div className={applied || report.status === "unchanged" ? "font-medium text-[#0f635b]" : "font-medium text-amber-800"}>
        AI 首轮排版 · {changed ? "已调整" + changed : Object.hasOwn(reportText, report.status) ? reportText[report.status] : "状态未知"}
      </div>
      {typeof report.note === "string" && report.note && <p className="text-[#474843]">{report.note}</p>}
      {meta.length > 0 && <p className="text-[#686b66]">{meta.join(" · ")}</p>}
    </div>
  );
}

const checks = [
  ["text_overlap", "文字重叠", "text_overlaps"], ["legend_overlap", "图例遮挡", "legend_overlaps"],
  ["chrome_overlap", "指北针或比例尺遮挡", "chrome_overlaps"], ["component_crowding", "组件间距过小", "crowded_components"],
  ["clipped_text", "文字裁切", "clipped_texts"], ["frame_overflow", "文字越界", "frame_overflow_texts"],
  ["chrome_zone", "饰件位置", "chrome_zone_issues"], ["legend_symbol_mismatch", "图例符号不一致", "legend_symbol_mismatches"],
  ["duplicate_legend", "重复图例"], ["panel_alignment", "子图对齐"], ["missing_halo", "注记缺少描边"],
  ["cluttered_annotation", "注记密集"], ["duplicate_panel_badge", "重复子图编号"], ["scientific_offset", "坐标轴偏移量"],
  ["subtitle_detected", "堆叠副标题"], ["callout_box", "白底贴片"], ["metadata_text", "图内元数据"],
  ["duplicate_axis_ticks", "重复刻度"], ["bare_axis_label", "坐标轴标签"], ["china_standard_map", "中国地图附图"],
  ["excessive_margin", "画布留白过多"], ["small_text", "字号过小"], ["fragmented_font_tiers", "字号层级过多"],
  ["non_even_font", "非偶数字号"],
] as const;

export function LayoutQuality({ figure, compact = false }: { figure: FigureItem; compact?: boolean }) {
  const diag = figure.layout_diagnostics;
  const flags = { ...diag?.hygiene, ...diag?.typography, excessive_margin_warning: diag?.excessive_margin_warning };
  const available = checks.filter(([code]) => typeof flags[code + "_warning"] === "boolean");
  const warnings = available.filter(([code]) => flags[code + "_warning"]);
  const sizes = diag?.typography?.font_sizes_pt;
  return (
    <section className="space-y-2 text-[11px]">
      {figure.layout_review && <FirstPass report={figure.layout_review} />}
      {!available.length ? <p className="text-[#686b66]">暂无版面质检结果</p> : (
        <details open={compact ? undefined : true} className="rounded border border-[#dfded8] bg-white p-2">
          <summary className={warnings.length ? "cursor-pointer text-amber-800" : "cursor-pointer text-[#0f635b]"}>
            上次成图质检 · {warnings.length ? warnings.length + " 项需复核" : available.length + " 项未发现异常"}
          </summary>
          {warnings.length > 0 && <ul className="space-y-1.5 mt-2">
            {warnings.map(([code, label, key]) => {
              const details = key && flags[key];
              return <li key={code} className="text-amber-800 break-words">
                {label}
                {Array.isArray(details) && details.filter((s) => typeof s === "string").map((s, i) => (
                  <div key={i} className="text-[10px] leading-relaxed text-[#575650]">{s}</div>
                ))}
              </li>;
            })}
          </ul>}
          <p className="mt-2 text-[#686b66] leading-relaxed">已检查 {available.length} 项。拖动时按边框预警，重绘后更新质检。</p>
          {Array.isArray(sizes) && sizes.length > 0 && <p className="text-[#575650]">字号层级 {sizes.join(" / ")} pt</p>}
        </details>
      )}
    </section>
  );
}

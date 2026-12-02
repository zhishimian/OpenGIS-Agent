"""ArcGIS Pro 高频 ArcPy 生产算子索引（覆盖 analysis/management/sa/na/3d/conversion）。"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class ArcPyToolSpec:
    tool_name: str
    toolbox: str
    extension: str | None
    summary: str
    required_params: tuple[str, ...]
    optional_params: tuple[str, ...] = ()
    keywords: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


ARCPY_CATALOG: tuple[ArcPyToolSpec, ...] = (
    # Analysis
    ArcPyToolSpec(
        "arcpy.analysis.Buffer", "analysis", None,
        "对点/线/面要素创建指定距离与融合方式的缓冲区。",
        ("in_features", "out_feature_class", "buffer_distance_or_field"),
        ("line_side", "line_end_type", "dissolve_option", "method"),
        ("buffer", "缓冲", "distance", "corridor"),
    ),
    ArcPyToolSpec(
        "arcpy.analysis.Clip", "analysis", None,
        "按裁剪多边形精确裁切矢量要素。",
        ("in_features", "clip_features", "out_feature_class"),
        ("cluster_tolerance",),
        ("clip", "裁剪", "extract", "vector"),
    ),
    ArcPyToolSpec(
        "arcpy.analysis.Intersect", "analysis", None,
        "计算多个矢量图层的几何交集与属性融合。",
        ("in_features", "out_feature_class"),
        ("join_attributes", "cluster_tolerance", "output_type"),
        ("intersect", "相交", "overlay"),
    ),
    ArcPyToolSpec(
        "arcpy.analysis.Union", "analysis", None,
        "计算多个面图层的几何并集并保留各自边界属性。",
        ("in_features", "out_feature_class"),
        ("join_attributes", "cluster_tolerance", "gaps"),
        ("union", "并集", "overlay"),
    ),
    ArcPyToolSpec(
        "arcpy.analysis.SpatialJoin", "analysis", None,
        "基于空间拓扑关系执行一对一或一对多空间连接与字段汇总。",
        ("target_features", "join_features", "out_feature_class"),
        ("join_operation", "join_type", "field_mapping", "match_option", "search_radius"),
        ("spatial join", "空间连接", "join", "contains", "within"),
    ),
    ArcPyToolSpec(
        "arcpy.analysis.Near", "analysis", None,
        "原地计算要素到最近邻要素的距离与最近点坐标。",
        ("in_features", "near_features"),
        ("search_radius", "location", "angle", "method"),
        ("near", "nearest", "最近邻", "distance"),
    ),
    ArcPyToolSpec(
        "arcpy.analysis.PairwiseBuffer", "analysis", None,
        "多核并行成对缓冲区构建，适合大规模路网与密集要素。",
        ("in_features", "out_feature_class", "buffer_distance_or_field"),
        ("dissolve_option", "dissolve_field", "method"),
        ("pairwise", "parallel", "buffer", "并行缓冲"),
    ),
    ArcPyToolSpec(
        "arcpy.analysis.PairwiseIntersect", "analysis", None,
        "多核并行矢量求交，适合大尺度叠加分析。",
        ("in_features", "out_feature_class"),
        ("join_attributes", "output_type"),
        ("pairwise", "intersect", "parallel", "并行相交"),
    ),
    # Data Management & Topology
    ArcPyToolSpec(
        "arcpy.management.Project", "management", None,
        "执行坐标系重投影与基准面地理变换。",
        ("in_dataset", "out_dataset", "out_coor_system"),
        ("transform_method", "in_coor_system"),
        ("project", "reproject", "crs", "投影", "epsg"),
    ),
    ArcPyToolSpec(
        "arcpy.management.ProjectRaster", "management", None,
        "将栅格重投影至目标 CRS 与像元分辨率。",
        ("in_raster", "out_raster", "out_coor_system"),
        ("resampling_type", "cell_size", "geographic_transform"),
        ("project raster", "栅格重投影", "resample", "crs"),
    ),
    ArcPyToolSpec(
        "arcpy.management.RepairGeometry", "management", None,
        "修复自相交、零面积环、空几何等非法拓扑。",
        ("in_features",),
        ("delete_null", "validation_method"),
        ("repair", "geometry", "valid", "拓扑修复"),
    ),
    ArcPyToolSpec(
        "arcpy.management.Dissolve", "management", None,
        "按指定分组字段聚合融合多边形或线要素。",
        ("in_features", "out_feature_class"),
        ("dissolve_field", "statistics_fields", "multi_part", "unsplit_lines"),
        ("dissolve", "融合", "aggregate"),
    ),
    ArcPyToolSpec(
        "arcpy.management.CreateFileGDB", "management", None,
        "创建标准 Esri File Geodatabase (.gdb) 容器。",
        ("out_folder_path", "out_name"),
        ("out_version",),
        ("gdb", "filegdb", "数据库"),
    ),
    ArcPyToolSpec(
        "arcpy.management.FeatureToLine", "management", None,
        "在平面交点处打断线要素（2D Planar Noding），适合构网前打断。",
        ("in_features", "out_feature_class"),
        ("cluster_tolerance", "attributes"),
        ("planar", "node", "split", "打断", "路网"),
    ),
    ArcPyToolSpec(
        "arcpy.management.MosaicToNewRaster", "management", None,
        "镶嵌多幅栅格为统一坐标系、像元类型和波段的新栅格。",
        ("input_rasters", "output_location", "raster_dataset_name_with_extension"),
        ("coordinate_system_for_the_raster", "pixel_type", "cellsize", "number_of_bands", "mosaic_method"),
        ("mosaic", "镶嵌", "dem"),
    ),
    ArcPyToolSpec(
        "arcpy.management.MinimumBoundingGeometry", "management", None,
        "计算最小外包矩形、凸包或最小外接圆。",
        ("in_features", "out_feature_class"),
        ("geometry_type", "group_option", "group_field"),
        ("envelope", "bounding", "包络", "凸包"),
    ),
    ArcPyToolSpec(
        "arcpy.management.ValidateTopology", "management", "Standard",
        "校验 FileGDB 要素数据集拓扑规则完整性。",
        ("in_topology",),
        ("visible_extent",),
        ("topology", "gdb", "拓扑检查"),
    ),
    # Spatial Analyst (Spatial Extension)
    ArcPyToolSpec(
        "arcpy.sa.TopoToRaster", "sa", "Spatial",
        "融合等高线、高程点、河网与边界生成水文连续 DEM（官方地形转栅格）。",
        ("in_feature_data",),
        ("cell_size", "extent", "enforce", "data_type"),
        ("topo", "dem", "等高线", "插值", "水文地形"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.ExtractByMask", "sa", "Spatial",
        "按掩膜矢量或栅格精确裁剪目标栅格。",
        ("in_raster", "in_mask_data"),
        (),
        ("mask", "clip", "掩膜提取", "raster"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.Fill", "sa", "Spatial",
        "填平 DEM 内部洼地以供水文流向/汇流计算（返回 Raster，需调用 .save(out_path)）。",
        ("in_surface_raster",),
        ("z_limit",),
        ("fill", "填洼", "sink", "hydrology"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.FlowDirection", "sa", "Spatial",
        "基于填洼 DEM 计算 D8 / DINF / MFD 流向栅格。",
        ("in_surface_raster",),
        ("force_flow", "flow_direction_type"),
        ("flow direction", "d8", "流向"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.FlowAccumulation", "sa", "Spatial",
        "基于流向栅格计算上游累计汇流像元数或权重汇水量。",
        ("in_flow_direction_raster",),
        ("in_weight_raster", "data_type", "flow_direction_type"),
        ("flow accumulation", "汇流累积", "河网"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.SnapPourPoint", "sa", "Spatial",
        "在搜索半径内将倾泻点捕捉至最大汇流累积像元。",
        ("in_pour_point_data", "in_accumulation_raster", "snap_distance"),
        ("pour_point_field",),
        ("snap pour point", "倾泻点", "捕捉"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.Watershed", "sa", "Spatial",
        "基于流向与倾泻点提取上游集水区/流域划分。",
        ("in_flow_direction_raster", "in_pour_point_data"),
        ("pour_point_field",),
        ("watershed", "catchment", "集水区", "流域"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.Slope", "sa", "Spatial",
        "计算 DEM 坡度（DEGREE 或 PERCENT_RISE）。",
        ("in_raster",),
        ("output_measurement", "z_factor", "method"),
        ("slope", "坡度", "terrain"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.Aspect", "sa", "Spatial",
        "计算 DEM 坡向（0–360°）。",
        ("in_raster",),
        ("method",),
        ("aspect", "坡向"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.ZonalStatisticsAsTable", "sa", "Spatial",
        "按分区要素统计栅格均值、总和、极值、标准差并输出属性表。",
        ("in_zone_data", "zone_field", "in_value_raster", "out_table"),
        ("ignore_nodata", "statistics_type"),
        ("zonal", "分区统计", "statistics", "raster"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.CostDistance", "sa", "Spatial",
        "计算基于成本栅格的最小累计通行成本距离与回溯方向。",
        ("in_source_data", "in_cost_raster"),
        ("maximum_distance", "out_backlink_raster"),
        ("cost distance", "成本距离", "path"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.CostPath", "sa", "Spatial",
        "依据成本距离与回溯方向计算最小成本路径（选线规划）。",
        ("in_destination_data", "in_cost_distance_raster", "in_cost_backlink_raster", "out_raster"),
        ("path_type", "destination_field"),
        ("cost path", "最小成本路径", "选线"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.KernelDensity", "sa", "Spatial",
        "计算点/线要素核密度栅格表面。",
        ("in_features", "population_field"),
        ("cell_size", "search_radius", "area_unit_scale_factor", "method"),
        ("kde", "kernel density", "核密度"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.Idw", "sa", "Spatial",
        "反距离权重空间插值。",
        ("in_point_features", "z_field"),
        ("cell_size", "power", "search_radius"),
        ("idw", "interpolation", "插值"),
    ),
    ArcPyToolSpec(
        "arcpy.sa.Kriging", "sa", "Spatial",
        "普通/泛克里金空间插值。",
        ("in_point_features", "z_field", "kriging_model"),
        ("cell_size", "search_radius"),
        ("kriging", "克里金", "插值"),
    ),
    # Network Analyst (Network Extension)
    ArcPyToolSpec(
        "arcpy.na.BuildNetwork", "na", "Network",
        "构建或重建网络数据集拓扑与连通性索引。",
        ("in_network_dataset",),
        (),
        ("network", "build", "路网数据集"),
    ),
    ArcPyToolSpec(
        "arcpy.na.MakeServiceAreaAnalysisLayer", "na", "Network",
        "创建网络服务区（等时圈/可达性范围）分析图层。",
        ("network_data_source",),
        ("layer_name", "travel_mode", "travel_direction", "cutoffs", "output_type"),
        ("service area", "isochrone", "服务区", "可达性", "network analyst"),
    ),
    ArcPyToolSpec(
        "arcpy.na.MakeODCostMatrixAnalysisLayer", "na", "Network",
        "创建起点-终点（OD）路网成本矩阵分析图层。",
        ("network_data_source",),
        ("layer_name", "travel_mode", "cutoff", "number_of_destinations_to_find"),
        ("od matrix", "od", "路网矩阵", "可达性"),
    ),
    ArcPyToolSpec(
        "arcpy.na.MakeClosestFacilityAnalysisLayer", "na", "Network",
        "创建最近设施点（医疗/消防/应急响应）路网分析图层。",
        ("network_data_source",),
        ("layer_name", "travel_mode", "travel_direction", "cutoff", "number_of_facilities_to_find"),
        ("closest facility", "最近设施", "应急", "可达性"),
    ),
    ArcPyToolSpec(
        "arcpy.na.MakeRouteAnalysisLayer", "na", "Network",
        "创建多停靠点最优路径与转向约束分析图层。",
        ("network_data_source",),
        ("layer_name", "travel_mode", "sequence", "time_of_day"),
        ("route", "路径", "转向"),
    ),
    ArcPyToolSpec(
        "arcpy.na.MakeLocationAllocationAnalysisLayer", "na", "Network",
        "创建设施选址-分配优化（P-中位 / 最大覆盖 / 最小设施数）分析图层。",
        ("network_data_source",),
        ("layer_name", "travel_mode", "problem_type", "number_of_facilities_to_locate", "cutoff"),
        ("location allocation", "选址", "p-median", "覆盖"),
    ),
    ArcPyToolSpec(
        "arcpy.na.AddLocations", "na", "Network",
        "向网络分析图层子层（Facilities / Incidents / Barriers）加载点线面要素。",
        ("in_network_analysis_layer", "sub_layer", "in_table"),
        ("field_mappings", "search_tolerance", "append", "snap_to_position_along_network"),
        ("add locations", "network", "barriers", "障碍"),
    ),
    ArcPyToolSpec(
        "arcpy.na.Solve", "na", "Network",
        "求解已配置的 Network Analyst 分析图层并产出结果路径/面/矩阵。",
        ("in_network_analysis_layer",),
        ("ignore_invalids", "terminate_on_solve_error"),
        ("solve", "求解", "network"),
    ),
    # 3D Analyst & Conversion
    ArcPyToolSpec(
        "arcpy.ddd.SurfaceVolume", "3d", "3D",
        "计算指定参考高程面之上或之下的表面体积（库容/土方）。",
        ("in_surface",),
        ("out_text_file", "reference_plane", "base_z", "z_factor"),
        ("surface volume", "体积", "库容", "土方"),
    ),
    ArcPyToolSpec(
        "arcpy.ddd.CutFill", "3d", "3D",
        "计算施工前后两期地形表面的挖填方量与空间分布。",
        ("in_before_surface", "in_after_surface", "out_raster"),
        ("z_factor",),
        ("cut fill", "土方", "挖填"),
    ),
    ArcPyToolSpec(
        "arcpy.ddd.Viewshed", "3d", "3D",
        "计算观察点对地形表面的通视/可视域分析。",
        ("in_raster", "in_observer_features", "out_raster"),
        ("z_factor", "curvature_correction"),
        ("viewshed", "可视域", "通视"),
    ),
    ArcPyToolSpec(
        "arcpy.conversion.ExportFeatures", "conversion", None,
        "将要素类/图层/Shapefile/GeoPackage 互相导出或带 SQL 筛选转换。",
        ("in_features", "out_features"),
        ("where_clause", "field_mapping"),
        ("export", "convert", "格式转换", "gdb", "shp"),
    ),
    ArcPyToolSpec(
        "arcpy.conversion.RasterToPolygon", "conversion", None,
        "将整型分类栅格矢量化为多边形要素类。",
        ("in_raster", "out_polygon_features"),
        ("simplify", "raster_field"),
        ("raster to polygon", "栅格转面", "矢量化"),
    ),
)


def search_catalog(
    query: str,
    *,
    toolbox: str | None = None,
    limit: int = 12,
) -> list[dict[str, Any]]:
    terms = [tok.strip().lower() for tok in query.split() if tok.strip()]
    tb_filter = toolbox.strip().lower() if isinstance(toolbox, str) and toolbox.strip() else None
    scored: list[tuple[int, ArcPyToolSpec]] = []
    for spec in ARCPY_CATALOG:
        if tb_filter and spec.toolbox.lower() != tb_filter:
            continue
        haystack = " ".join([
            spec.tool_name,
            spec.toolbox,
            spec.summary,
            *spec.required_params,
            *spec.optional_params,
            *spec.keywords,
        ]).lower()
        if not terms:
            score = 1
        else:
            score = sum(
                (3 if term in spec.tool_name.lower() else 2 if any(term in kw.lower() for kw in spec.keywords) else 1)
                for term in terms
                if term in haystack
            )
            if score == 0:
                continue
        scored.append((score, spec))
    scored.sort(key=lambda item: (-item[0], item[1].tool_name))
    return [spec.to_dict() for _, spec in scored[: max(1, min(int(limit), 30))]]

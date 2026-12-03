# ArcGIS Pro Network Analyst (`run_arcpy_script`) Recipe

Use this recipe when `has_arcgis_pro` is available and a task requires native Network Analyst (`ServiceArea`, `ODCostMatrix`, `ClosestFacility`, `LocationAllocation`) inside a single stateful `propy.bat` process via `run_arcpy_script(..., extensions=["Network"])`.

## Portability Rules (Zero Hardcoding)

- Never hardcode schema versions (`3.1.0`), coordinate systems, drive letters, or machine paths.
- Always derive the Network Dataset XML template dynamically from the target FileGDB using `CreateNetworkDataset` + `CreateTemplateFromNetworkDataset`, edit it with `xml.dom.minidom` (not `ElementTree.write()`, which drops `xmlns:typens`/`xmlns:xs` namespace declarations used inside `xsi:type` attributes and triggers `ERROR 030177`), and re-apply it via `CreateNetworkDatasetFromTemplate`.
- Note for standalone scripts: run everything end-to-end inside one `run_arcpy_script` call (the OpenGIS runner safely handles extension checkout and isolates user-site packages automatically).

## Dynamic Custom Cost Attribute (`Minutes`) + `ServiceArea` / `ODCostMatrix`

When input road data has a computed cost column (for example `Minutes` of type `DOUBLE`) rather than a pre-built Network Dataset:

```python
from pathlib import Path
from xml.dom import minidom
import arcpy

arcpy.env.overwriteOutput = True

# Assume roads_fc already resides inside feature dataset `fd` (with field `Minutes` populated)
nd_name = "RoadND"
nd_path = str(Path(fd) / nd_name)
tpl_raw = str(work_dir / "nd_tpl_raw.xml")
tpl_mod = str(work_dir / "nd_tpl_minutes.xml")

# 1. Create starter Network Dataset (gives valid schema/CRS/source XML) and export template
arcpy.na.CreateNetworkDataset(fd, nd_name, [roads_fc_name])
arcpy.na.CreateTemplateFromNetworkDataset(nd_path, tpl_raw)

# 2. Inject `Minutes` cost attribute via xml.dom.minidom (preserves all xmlns:* attributes)
doc = minidom.parseString(Path(tpl_raw).read_text(encoding="utf-8"))

def _set_child_text(parent, tag: str, value: str) -> None:
    el = [c for c in parent.childNodes if c.nodeType == c.ELEMENT_NODE and c.tagName == tag][0]
    if el.firstChild is None:
        el.appendChild(doc.createTextNode(value))
    else:
        el.firstChild.data = value

attrs_el = doc.getElementsByTagName("EvaluatedNetworkAttributes")[0]
len_attr = attrs_el.getElementsByTagName("EvaluatedNetworkAttribute")[0]
min_attr = len_attr.cloneNode(deep=True)
max_id = max(int(n.firstChild.data) for n in attrs_el.getElementsByTagName("ID") if n.parentNode.tagName == "EvaluatedNetworkAttribute")
_set_child_text(min_attr, "ID", str(max_id + 1))
_set_child_text(min_attr, "Name", "Minutes")
_set_child_text(min_attr, "Units", "Minutes")
_set_child_text(min_attr, "UsageType", "esriNAUTCost")
_set_child_text(min_attr, "DataType", "esriNADTDouble")
_set_child_text(min_attr, "UseByDefault", "true")
_set_child_text(len_attr, "UseByDefault", "false")
attrs_el.appendChild(min_attr)

assigns_el = doc.getElementsByTagName("NetworkAssignments")[0]
cloned = []
for assign in assigns_el.getElementsByTagName("NetworkAssignment"):
    nat = [c for c in assign.childNodes if c.nodeType == c.ELEMENT_NODE and c.tagName == "NetworkAttributeName"]
    if nat and nat[0].firstChild and nat[0].firstChild.data == "Length":
        c_node = assign.cloneNode(deep=True)
        _set_child_text(c_node, "NetworkAttributeName", "Minutes")
        is_def = [c for c in c_node.childNodes if c.nodeType == c.ELEMENT_NODE and c.tagName == "IsDefault"][0].firstChild.data
        if is_def == "false":
            for prop in c_node.getElementsByTagName("PropertySetProperty"):
                key = [c for c in prop.childNodes if c.nodeType == c.ELEMENT_NODE and c.tagName == "Key"][0].firstChild.data
                if key == "Expression":
                    val = [c for c in prop.childNodes if c.nodeType == c.ELEMENT_NODE and c.tagName == "Value"][0]
                    val.firstChild.data = "!Minutes!"
        cloned.append(c_node)
for c_node in cloned:
    assigns_el.appendChild(c_node)

Path(tpl_mod).write_text(doc.documentElement.toxml(), encoding="utf-8")

# 3. Rebuild Network Dataset from modified template and BuildNetwork
arcpy.management.Delete(nd_path)
arcpy.na.CreateNetworkDatasetFromTemplate(tpl_mod, fd)
arcpy.na.BuildNetwork(nd_path)
```

## Verified Analysis Layer & Snap Filtering Calls

- **Valid `MakeServiceAreaAnalysisLayer` enums**:
  - `travel_mode=""` (when no named TravelMode is defined, uses default `Cost` attribute `UseByDefault="true"`).
  - `travel_direction`: `"FROM_FACILITIES"` or `"TO_FACILITIES"` (never `"TRAVEL_FROM"`).
  - `output_type`: `"POLYGONS"`, `"LINES"`, or `"POLYGONS_AND_LINES"`.
  - `polygon_detail`: `"STANDARD"` or `"HIGH"`; `geometry_at_overlaps`: `"OVERLAP"` / `"DISSOLVE"` / `"SPLIT"`; `geometry_at_cutoffs`: `"RINGS"` / `"DISKS"`.
- **Snapping to specific road classes only**:
  If a dataset splits roads or filters snap targets, either load a pre-filtered roads feature class when building or use `AddLocations(..., search_criteria=[[edge_source_name, "SHAPE"]], search_query=[[edge_source_name, "fclass IN ('primary','secondary','tertiary')"]])` (always pass `"SHAPE"`, not `"NONE"`, for edge snapping).
- **Extract solved outputs**:
  Use `sub = arcpy.na.GetNAClassNames(na_lyr)` (`sub["Facilities"]`, `sub["SAPolygons"]`, `sub["Origins"]`, `sub["Destinations"]`, `sub["ODLines"]`), then `arcpy.management.CopyFeatures(f"{layer_name}\\{sub['SAPolygons']}", out_fc)`.

"""QGIS 桌面插件入口（严格遵守主线程/后台隔离边界）。"""
from __future__ import annotations

from typing import Any


def classFactory(iface: Any) -> Any:
    from .dock_widget import OpenGISPlugin

    return OpenGISPlugin(iface)

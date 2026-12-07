from __future__ import annotations

import shutil
from pathlib import Path

from setuptools import setup
from setuptools.command.build_py import build_py as _build_py


class build_py(_build_py):
    """Copy canonical non-code runtime assets into the installed package."""

    def run(self) -> None:
        project_root = Path(__file__).resolve().parent
        target_root = Path(self.build_lib) / "astragrid_ztf" / "_pipeline_resources"
        if target_root.exists():
            shutil.rmtree(target_root)
        super().run()
        for directory in ("config", "schemas", "prompts"):
            shutil.copytree(
                project_root / directory,
                target_root / directory,
                dirs_exist_ok=True,
            )
        examples_target = target_root / "examples"
        examples_target.mkdir(parents=True, exist_ok=True)
        for fixture in (project_root / "examples").glob("skybot_*.vot"):
            shutil.copy2(fixture, examples_target / fixture.name)


setup(cmdclass={"build_py": build_py})

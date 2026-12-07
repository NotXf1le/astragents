from __future__ import annotations

import gzip
import io
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from PIL import Image

from .measurements import image_metrics
from .util import sha256_bytes

MAX_COMPRESSED_CUTOUT = 16 * 1024 * 1024
MAX_DECOMPRESSED_CUTOUT = 64 * 1024 * 1024
MAX_CUTOUT_PIXELS = 4_000_000
DETERMINISTIC_CHECKSUM_COMMENT = "Astragents deterministic packet writer"


def validated_fits_image_shape(hdu: fits.hdu.base.ExtensionHDU) -> tuple[int, int] | None:
    """Validate declared image dimensions before Astropy materializes pixel data."""
    if not isinstance(hdu, (fits.PrimaryHDU, fits.ImageHDU, fits.CompImageHDU)):
        return None
    header = hdu.header
    try:
        axes = int(header.get("NAXIS", 0))
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Unsafe FITS image dimensions") from exc
    if axes == 0:
        return None
    if axes != 2:
        raise ValueError(f"Unsafe FITS image axis count: {axes}")
    try:
        width = int(header["NAXIS1"])
        height = int(header["NAXIS2"])
    except (KeyError, TypeError, ValueError, OverflowError) as exc:
        raise ValueError("Unsafe FITS image dimensions") from exc
    if width <= 0 or height <= 0 or width > MAX_CUTOUT_PIXELS or height > MAX_CUTOUT_PIXELS:
        raise ValueError(f"Unsafe FITS image shape: ({height}, {width})")
    if width * height > MAX_CUTOUT_PIXELS:
        raise ValueError(f"Unsafe FITS image shape: ({height}, {width})")
    return height, width


def _write_deterministic_fits(hdu: fits.PrimaryHDU, destination: Path) -> None:
    # Astropy's checksum=True path embeds the wall-clock time in CHECKSUM and
    # DATASUM comments. Add the same standards-compliant checksum with a fixed
    # provenance comment so replayed scientific inputs produce identical bytes.
    hdu.add_checksum(when=DETERMINISTIC_CHECKSUM_COMMENT)
    hdu.writeto(destination, overwrite=True, checksum=False)


def decode_cutout(blob: bytes) -> tuple[np.ndarray, fits.Header, bytes]:
    if not blob:
        raise ValueError("Empty cutout")
    if len(blob) > MAX_COMPRESSED_CUTOUT:
        raise ValueError("Compressed cutout exceeds the safe size limit")
    if blob[:2] == b"\x1f\x8b":
        with gzip.GzipFile(fileobj=io.BytesIO(blob)) as stream:
            raw = stream.read(MAX_DECOMPRESSED_CUTOUT + 1)
    else:
        raw = blob
    if len(raw) > MAX_DECOMPRESSED_CUTOUT:
        raise ValueError("Decoded cutout exceeds the safe size limit")
    with fits.open(io.BytesIO(raw), ignore_missing_simple=True, memmap=False) as hdul:
        declared_shape = validated_fits_image_shape(hdul[0])
        if declared_shape is None or hdul[0].data is None:
            raise ValueError("FITS has no pixels")
        data = np.asarray(hdul[0].data, dtype=np.float32)
        header = hdul[0].header.copy()
    if data.ndim != 2 or data.shape != declared_shape or data.size == 0 or data.size > MAX_CUTOUT_PIXELS:
        raise ValueError(f"Unsafe FITS image shape: {data.shape}")
    data[~np.isfinite(data)] = np.nan
    return data, header, raw


def _preserve_celestial_wcs(source: fits.Header, destination: fits.Header) -> bool:
    try:
        celestial = WCS(source).celestial
        if not celestial.has_celestial:
            return False
        for card in celestial.to_header(relax=True).cards:
            if card.keyword and card.keyword not in {"COMMENT", "HISTORY"}:
                destination[card.keyword] = (card.value, card.comment)
        return True
    except (ValueError, TypeError):
        return False


def write_sanitized_fits(
    blob: bytes,
    destination: Path,
    *,
    epoch: int,
    plane: str,
    preserve_celestial_wcs: bool = False,
) -> dict:
    data, original_header, raw = decode_cutout(blob)
    # NaNs in ZTF alert cutouts are scientific bad-pixel flags. Replacing them
    # with background-like zeroes destroys the distinction between missing and
    # measured data, so the sanitized science plane intentionally retains them.
    hdu = fits.PrimaryHDU(data.astype(np.float32))
    hdu.header["AGVER"] = "1.0"
    hdu.header["AGEPOCH"] = int(epoch)
    hdu.header["AGPLANE"] = plane
    if original_header.get("BUNIT"):
        hdu.header["BUNIT"] = str(original_header.get("BUNIT"))[:60]
    if preserve_celestial_wcs:
        _preserve_celestial_wcs(original_header, hdu.header)
    destination.parent.mkdir(parents=True, exist_ok=True)
    _write_deterministic_fits(hdu, destination)
    mask = (~np.isfinite(data)).astype(np.uint8)
    mask_fits = destination.with_name(f"{destination.stem}_bad_pixel_mask.fits")
    mask_hdu = fits.PrimaryHDU(mask)
    mask_hdu.header["AGVER"] = "1.0"
    mask_hdu.header["AGEPOCH"] = int(epoch)
    mask_hdu.header["AGPLANE"] = plane
    mask_hdu.header["MASKVAL"] = 1
    _write_deterministic_fits(mask_hdu, mask_fits)
    mask_png = destination.with_name(f"{destination.stem}_bad_pixel_mask.png")
    mask_pixels = np.flipud(mask * 255)
    mask_image = Image.fromarray(mask_pixels, mode="L")
    mask_image = mask_image.resize(
        (mask_image.width * 5, mask_image.height * 5),
        Image.Resampling.NEAREST,
    )
    mask_image.save(mask_png)
    canonical_mask_fits = None
    canonical_mask_png = None
    if plane == "difference":
        canonical_mask_fits = destination.with_name("bad_pixel_mask.fits")
        canonical_mask_png = destination.with_name("bad_pixel_mask.png")
        _write_deterministic_fits(mask_hdu, canonical_mask_fits)
        mask_image.save(canonical_mask_png)
    metrics = image_metrics(data)
    return {
        "source_sha256": sha256_bytes(blob),
        "decoded_sha256": sha256_bytes(raw),
        "shape": list(data.shape),
        "public_file": destination.name,
        "bad_pixel_mask_fits": mask_fits.name,
        "bad_pixel_mask_png": mask_png.name,
        "canonical_bad_pixel_mask_fits": (
            canonical_mask_fits.name if canonical_mask_fits else None
        ),
        "canonical_bad_pixel_mask_png": (
            canonical_mask_png.name if canonical_mask_png else None
        ),
        **metrics,
    }


def write_preview(fits_path: Path, destination: Path, *, difference: bool) -> None:
    with fits.open(fits_path, memmap=False) as hdul:
        declared_shape = validated_fits_image_shape(hdul[0])
        if declared_shape is None:
            raise ValueError("FITS has no pixels")
        data = np.asarray(hdul[0].data, dtype=np.float32)
        if data.shape != declared_shape:
            raise ValueError(f"Unsafe FITS image shape: {data.shape}")
    finite = data[np.isfinite(data)]
    if finite.size == 0:
        pixels = np.zeros(data.shape, dtype=np.uint8)
    elif difference:
        scale = max(float(np.percentile(np.abs(finite), 99.0)), 1e-12)
        normalized = np.clip((data / scale + 1.0) * 0.5, 0, 1)
        pixels = np.round(np.nan_to_num(normalized, nan=0.5) * 255).astype(np.uint8)
    else:
        lo, hi = np.percentile(finite, [1.0, 99.5])
        hi = max(float(hi), float(lo) + 1e-12)
        normalized = np.clip((data - lo) / (hi - lo), 0, 1)
        normalized = np.arcsinh(8 * normalized) / np.arcsinh(8)
        pixels = np.round(np.nan_to_num(normalized, nan=0) * 255).astype(np.uint8)
    pixels = np.flipud(pixels)
    image = Image.fromarray(pixels, mode="L")
    image = image.resize((image.width * 5, image.height * 5), Image.Resampling.NEAREST)
    destination.parent.mkdir(parents=True, exist_ok=True)
    image.save(destination)


def write_annotated_preview(
    fits_path: Path,
    destination: Path,
    *,
    difference: bool,
) -> None:
    """Write the normal preview with masked pixels explicitly colored magenta."""
    temporary = destination.with_name(f".{destination.name}.grayscale.png")
    try:
        write_preview(fits_path, temporary, difference=difference)
        with fits.open(fits_path, memmap=False) as hdul:
            declared_shape = validated_fits_image_shape(hdul[0])
            if declared_shape is None:
                raise ValueError("FITS has no pixels")
            data = np.asarray(hdul[0].data, dtype=np.float32)
            if data.shape != declared_shape:
                raise ValueError(f"Unsafe FITS image shape: {data.shape}")
        mask = np.flipud(~np.isfinite(data))
        mask = np.repeat(np.repeat(mask, 5, axis=0), 5, axis=1)
        with Image.open(temporary) as grayscale:
            rgb = np.asarray(grayscale.convert("RGB")).copy()
        rgb[mask] = np.array([255, 0, 255], dtype=np.uint8)
        image = Image.fromarray(rgb, mode="RGB")
        image.save(destination)
    finally:
        temporary.unlink(missing_ok=True)

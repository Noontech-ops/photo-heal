use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn inpaint_fast(
    image_rgba: &[u8],
    width: u32,
    height: u32,
    mask: &[u8],
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let npix = w * h;

    if image_rgba.len() < npix * 4 || mask.len() < npix {
        return image_rgba.to_vec();
    }

    let mut out = image_rgba.to_vec();
    let mut filled: Vec<bool> = mask.iter().map(|&m| m < 128).collect();

    // Build distance-to-boundary map for masked pixels using BFS.
    let mut dist: Vec<u32> = vec![u32::MAX; npix];
    let mut queue: std::collections::VecDeque<usize> = std::collections::VecDeque::new();

    for idx in 0..npix {
        if filled[idx] {
            dist[idx] = 0;
        }
    }

    // Seed: masked pixels adjacent to at least one filled pixel.
    for y in 0..h {
        for x in 0..w {
            let idx = y * w + x;
            if !filled[idx] {
                let mut border = false;
                for &(dx, dy) in &[(-1i32, 0), (1, 0), (0, -1), (0, 1)] {
                    let nx = x as i32 + dx;
                    let ny = y as i32 + dy;
                    if nx >= 0 && nx < w as i32 && ny >= 0 && ny < h as i32 {
                        let ni = ny as usize * w + nx as usize;
                        if filled[ni] {
                            border = true;
                            break;
                        }
                    }
                }
                if border {
                    dist[idx] = 1;
                    queue.push_back(idx);
                }
            }
        }
    }

    // BFS to assign layers.
    while let Some(idx) = queue.pop_front() {
        let x = idx % w;
        let y = idx / w;
        let d = dist[idx];
        for &(dx, dy) in &[(-1i32, 0), (1, 0), (0, -1), (0, 1)] {
            let nx = x as i32 + dx;
            let ny = y as i32 + dy;
            if nx >= 0 && nx < w as i32 && ny >= 0 && ny < h as i32 {
                let ni = ny as usize * w + nx as usize;
                if !filled[ni] && dist[ni] > d + 1 {
                    dist[ni] = d + 1;
                    queue.push_back(ni);
                }
            }
        }
    }

    // Determine max distance for ordering.
    let max_dist = dist.iter().filter(|&&d| d != u32::MAX && d > 0).copied().max().unwrap_or(1);

    // Fill layer by layer from boundary inward using exemplar-based patch matching.
    let patch_half: i32 = 3; // 7x7 patch
    let search_radius: i32 = 30;

    for current_dist in 1..=max_dist {
        // Collect pixels at this distance.
        let layer: Vec<usize> = (0..npix).filter(|&i| dist[i] == current_dist).collect();

        for &idx in &layer {
            let tx = (idx % w) as i32;
            let ty = (idx / w) as i32;

            // Search for best matching patch among filled pixels nearby.
            let mut best_ssd = f64::MAX;
            let mut best_idx = idx;

            let x_start = (tx - search_radius).max(patch_half) as usize;
            let x_end = ((tx + search_radius).min(w as i32 - 1 - patch_half)) as usize;
            let y_start = (ty - search_radius).max(patch_half) as usize;
            let y_end = ((ty + search_radius).min(h as i32 - 1 - patch_half)) as usize;

            // Step through candidates with stride for speed.
            let stride = 2usize;
            let mut sy = y_start;
            while sy <= y_end {
                let mut sx = x_start;
                while sx <= x_end {
                    let si = sy * w + sx;
                    if !filled[si] {
                        sx += stride;
                        continue;
                    }

                    // Compare patch.
                    let mut ssd = 0.0f64;
                    let mut count = 0u32;
                    let mut valid = true;

                    for py in -patch_half..=patch_half {
                        for px in -patch_half..=patch_half {
                            let cx = tx + px;
                            let cy = ty + py;
                            let csx = sx as i32 + px;
                            let csy = sy as i32 + py;

                            if cx < 0 || cx >= w as i32 || cy < 0 || cy >= h as i32
                                || csx < 0 || csx >= w as i32 || csy < 0 || csy >= h as i32
                            {
                                continue;
                            }

                            let ci = cy as usize * w + cx as usize;
                            let csi = csy as usize * w + csx as usize;

                            // Only compare known target pixels with source pixels.
                            if filled[ci] && filled[csi] {
                                for c in 0..3 {
                                    let diff = out[ci * 4 + c] as f64 - out[csi * 4 + c] as f64;
                                    ssd += diff * diff;
                                }
                                count += 1;
                            }

                            if !filled[csi] {
                                valid = false;
                                break;
                            }
                        }
                        if !valid {
                            break;
                        }
                    }

                    if valid && count > 0 {
                        let norm_ssd = ssd / count as f64;
                        if norm_ssd < best_ssd {
                            best_ssd = norm_ssd;
                            best_idx = si;
                        }
                    }

                    sx += stride;
                }
                sy += stride;
            }

            // If we found a good match, copy the center pixel from the best patch.
            if best_idx != idx {
                for c in 0..4 {
                    out[idx * 4 + c] = out[best_idx * 4 + c];
                }
            } else {
                // Fallback: weighted average of nearby filled pixels.
                fill_pixel_weighted(&out.clone(), &filled, w, h, idx, &mut out);
            }

            filled[idx] = true;
        }
    }

    // Fill any remaining masked pixels that BFS didn't reach.
    for idx in 0..npix {
        if !filled[idx] {
            fill_pixel_weighted(&out.clone(), &filled, w, h, idx, &mut out);
            filled[idx] = true;
        }
    }

    // Light Gaussian-ish smoothing pass on the filled region to reduce seams.
    let mut smoothed = out.clone();
    for idx in 0..npix {
        if mask[idx] >= 128 {
            let x = idx % w;
            let y = idx / w;
            let mut r = 0.0f64;
            let mut g = 0.0f64;
            let mut b = 0.0f64;
            let mut weight = 0.0f64;

            for dy in -1i32..=1 {
                for dx in -1i32..=1 {
                    let nx = x as i32 + dx;
                    let ny = y as i32 + dy;
                    if nx >= 0 && nx < w as i32 && ny >= 0 && ny < h as i32 {
                        let ni = ny as usize * w + nx as usize;
                        let w_val = if dx == 0 && dy == 0 { 4.0 } else if dx == 0 || dy == 0 { 2.0 } else { 1.0 };
                        r += out[ni * 4] as f64 * w_val;
                        g += out[ni * 4 + 1] as f64 * w_val;
                        b += out[ni * 4 + 2] as f64 * w_val;
                        weight += w_val;
                    }
                }
            }

            smoothed[idx * 4] = (r / weight) as u8;
            smoothed[idx * 4 + 1] = (g / weight) as u8;
            smoothed[idx * 4 + 2] = (b / weight) as u8;
            smoothed[idx * 4 + 3] = 255;
        }
    }

    smoothed
}

fn fill_pixel_weighted(src: &[u8], filled: &[bool], w: usize, h: usize, idx: usize, out: &mut [u8]) {
    let x = idx % w;
    let y = idx / w;
    let radius = 10i32;

    let mut r = 0.0f64;
    let mut g = 0.0f64;
    let mut b = 0.0f64;
    let mut total_w = 0.0f64;

    for dy in -radius..=radius {
        for dx in -radius..=radius {
            let nx = x as i32 + dx;
            let ny = y as i32 + dy;
            if nx >= 0 && nx < w as i32 && ny >= 0 && ny < h as i32 {
                let ni = ny as usize * w + nx as usize;
                if filled[ni] {
                    let d2 = (dx * dx + dy * dy) as f64;
                    let weight = 1.0 / (1.0 + d2);
                    r += src[ni * 4] as f64 * weight;
                    g += src[ni * 4 + 1] as f64 * weight;
                    b += src[ni * 4 + 2] as f64 * weight;
                    total_w += weight;
                }
            }
        }
    }

    if total_w > 0.0 {
        out[idx * 4] = (r / total_w) as u8;
        out[idx * 4 + 1] = (g / total_w) as u8;
        out[idx * 4 + 2] = (b / total_w) as u8;
        out[idx * 4 + 3] = 255;
    }
}

#[wasm_bindgen]
pub fn inpaint(
    image_data: &[u8],
    mask_data: &[u8],
    patch_size: u32,
) -> Result<Vec<u8>, JsValue> {
    let img = image::load_from_memory(image_data)
        .map_err(|e| JsValue::from_str(&format!("Image load error: {e}")))?
        .to_rgba8();
    let mask_img = image::load_from_memory(mask_data)
        .map_err(|e| JsValue::from_str(&format!("Mask load error: {e}")))?
        .to_luma8();

    let (w, h) = img.dimensions();
    let (mw, mh) = mask_img.dimensions();

    if w != mw || h != mh {
        return Err(JsValue::from_str("Image and mask dimensions must match"));
    }

    let rgba = img.into_raw();
    let mask_vec: Vec<u8> = mask_img.into_raw().iter().map(|&v| if v > 128 { 255 } else { 0 }).collect();

    let _ = patch_size; // reserved for future use, currently fixed
    let result = inpaint_fast(&rgba, w, h, &mask_vec);

    // Encode back to PNG.
    let out_img: image::RgbaImage = image::ImageBuffer::from_raw(w, h, result)
        .ok_or_else(|| JsValue::from_str("Failed to create output image"))?;

    let mut png_buf: Vec<u8> = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut png_buf);
    image::ImageEncoder::write_image(
        encoder,
        out_img.as_raw(),
        w,
        h,
        image::ExtendedColorType::Rgba8,
    )
    .map_err(|e| JsValue::from_str(&format!("PNG encode error: {e}")))?;

    Ok(png_buf)
}

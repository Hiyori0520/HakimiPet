using System.Drawing;

namespace HakimiPet.Host.Services;

public readonly record struct CursorSample(double X, double Y, double TimeMs);

public readonly record struct ThrowVelocity(double Vx, double Vy)
{
    public double Speed => double.Hypot(Vx, Vy);
}

public readonly record struct PetPhysicsBounds(int MinX, int MaxX, int MinY, int MaxY);

public readonly record struct BounceEvent(string Axis, string Side, double ImpactSpeed, double Intensity);

public struct ThrowPhysicsState
{
    public double X;
    public double Y;
    public double Vx;
    public double Vy;
}

/// <summary>
/// Pure native physics & cursor-velocity estimator for dragging, flinging, and
/// screen work-area edge bouncing. All coordinates/velocities are in physical pixels
/// and scaled proportionally by DPI so behavior feels identical across 100%-200% displays.
/// </summary>
public static class PetThrowPhysics
{
    public const int PetCenterXCss = 560;
    public const int FootAnchorYCss = 446;
    private const double BodyHalfWidthUnitCss = 88.0;
    private const double BodyHeightUnitCss = 308.0;

    public const double DragStartThresholdCss = 6.0;
    public const double SampleWindowMs = 140.0;
    private const double StaleHoldMs = 105.0;
    private const double FadeStartMs = 48.0;
    private const double MinSpanMs = 8.0;
    private const double MinRecentDisplacementCss = 8.0;
    private const double SignificantStepCss = 2.0;
    private const double ThrowGain = 1.08;

    public const double FlingThresholdCss = 280.0;
    public const double MaxThrowSpeedCss = 3600.0;

    private const double GravityCss = 2400.0;
    private const double MaxFallSpeedCss = 3600.0;
    public const double GravityAirDrag = 0.32;
    private const double GravityWallRestitution = 0.76;
    private const double GravityCeilingRestitution = 0.70;
    private const double GravityFloorRestitution = 0.62;
    private const double GravityFloorImpactFriction = 0.82;
    private const double GravityFloorSlideDrag = 5.4;
    private const double GravityFloorMinBounceCss = 220.0;
    private const double GravityWallMinEventCss = 150.0;
    private const double GravitySettleVxCss = 34.0;

    public const double FloatAirDrag = 0.92;
    private const double FloatWallRestitution = 0.85;
    private const double FloatWallMinEventCss = 135.0;
    private const double FloatSettleSpeedCss = 40.0;

    private const double StrongImpactRefCss = 1600.0;

    public static void PruneSamples(List<CursorSample> samples, double nowMs, double windowMs = SampleWindowMs)
    {
        var cutoff = nowMs - windowMs;
        var removeCount = 0;
        while (removeCount < samples.Count && samples[removeCount].TimeMs < cutoff)
        {
            removeCount++;
        }
        if (removeCount > 0)
        {
            samples.RemoveRange(0, removeCount);
        }
    }

    /// <summary>
    /// Record a physical cursor sample only when position actually changed, preventing
    /// stationary/duplicate ticks from diluting flick segment speeds.
    /// </summary>
    public static bool RecordSample(List<CursorSample> samples, double x, double y, double nowMs, double dpiScale)
    {
        PruneSamples(samples, nowMs);
        if (samples.Count > 0)
        {
            var last = samples[^1];
            if (Math.Abs(x - last.X) < 0.01 && Math.Abs(y - last.Y) < 0.01)
            {
                return false;
            }
            // Ignore sub-millisecond duplicate timestamps by replacing latest
            if (nowMs - last.TimeMs < 0.5)
            {
                samples[^1] = new CursorSample(x, y, nowMs);
                return false;
            }
        }

        samples.Add(new CursorSample(x, y, nowMs));
        if (samples.Count > 64)
        {
            samples.RemoveRange(0, samples.Count - 64);
        }
        return samples.Count >= 2 &&
               double.Hypot(x - samples[^2].X, y - samples[^2].Y) >= Math.Max(1.5, SignificantStepCss * Math.Max(0.5, dpiScale));
    }

    /// <summary>
    /// Estimate release velocity (physical px/s) from real Win32 cursor motion.
    /// Blends recency-weighted velocity with the peak coherent flick segment inside the last 100ms
    /// so natural finger-lift deceleration right before button release never swallows a throw,
    /// while holding still (>= 105ms) reliably zeroes velocity (even with 1px optical mouse jitter).
    /// </summary>
    public static ThrowVelocity EstimateReleaseVelocity(IReadOnlyList<CursorSample> samples, double nowMs, double dpiScale)
    {
        var dpi = Math.Max(0.5, dpiScale > 0 ? dpiScale : 1.0);
        if (samples.Count < 2) return default;

        var cutoff = nowMs - SampleWindowMs;
        var firstIdx = 0;
        while (firstIdx < samples.Count && samples[firstIdx].TimeMs < cutoff)
        {
            firstIdx++;
        }

        var count = samples.Count - firstIdx;
        if (count < 2) return default;

        // Require actual net displacement inside the last StaleHoldMs window (defeats 1px optical jitter after stopping)
        var holdCutoff = nowMs - StaleHoldMs;
        var holdFirstIdx = firstIdx;
        while (holdFirstIdx < samples.Count && samples[holdFirstIdx].TimeMs < holdCutoff)
        {
            holdFirstIdx++;
        }
        if (holdFirstIdx >= samples.Count) return default;

        var latest = samples[^1];
        if (nowMs - latest.TimeMs > StaleHoldMs) return default;

        var recentDisp = double.Hypot(latest.X - samples[holdFirstIdx].X, latest.Y - samples[holdFirstIdx].Y);
        var minStep = Math.Max(2.0, SignificantStepCss * dpi);
        var lastSignificantMs = double.NegativeInfinity;
        var totalRecentPath = 0.0;
        for (var i = Math.Max(firstIdx + 1, holdFirstIdx); i < samples.Count; i++)
        {
            var segDist = double.Hypot(samples[i].X - samples[i - 1].X, samples[i].Y - samples[i - 1].Y);
            if (samples[i].TimeMs >= holdCutoff)
            {
                totalRecentPath += segDist;
            }
            if (segDist >= minStep)
            {
                lastSignificantMs = samples[i].TimeMs;
            }
        }

        if (recentDisp < MinRecentDisplacementCss * dpi && totalRecentPath < MinRecentDisplacementCss * 1.5 * dpi)
        {
            return default;
        }
        if (double.IsNegativeInfinity(lastSignificantMs) || nowMs - lastSignificantMs > StaleHoldMs)
        {
            return default;
        }

        var earliest = samples[firstIdx];
        var totalSpanMs = latest.TimeMs - earliest.TimeMs;
        if (totalSpanMs < MinSpanMs) return default;

        // Recency-weighted segment average across active window
        double sumVx = 0, sumVy = 0, sumWeight = 0;
        for (var i = firstIdx + 1; i < samples.Count; i++)
        {
            var prev = samples[i - 1];
            var curr = samples[i];
            var dtMs = curr.TimeMs - prev.TimeMs;
            if (dtMs < 1.0) continue;
            var progress = (curr.TimeMs - earliest.TimeMs) / totalSpanMs;
            var weight = dtMs * (0.30 + 0.70 * progress);
            var segVx = (curr.X - prev.X) / dtMs * 1000.0;
            var segVy = (curr.Y - prev.Y) / dtMs * 1000.0;
            sumVx += segVx * weight;
            sumVy += segVy * weight;
            sumWeight += weight;
        }

        if (sumWeight <= 0) return default;

        var avgVx = sumVx / sumWeight;
        var avgVy = sumVy / sumWeight;
        var avgSpeed = double.Hypot(avgVx, avgVy);

        // Find peak velocity over coherent >= 18ms sub-spans within the last 105ms to compensate for
        // slight natural deceleration while lifting the finger off the mouse switch.
        double peakVx = avgVx, peakVy = avgVy, peakSpeed = avgSpeed;
        var peakCutoff = nowMs - 105.0;
        for (var i = firstIdx; i < samples.Count - 1; i++)
        {
            if (samples[i].TimeMs < peakCutoff) continue;
            for (var j = i + 1; j < samples.Count; j++)
            {
                var span = samples[j].TimeMs - samples[i].TimeMs;
                if (span < 16.0) continue;
                var svx = (samples[j].X - samples[i].X) / span * 1000.0;
                var svy = (samples[j].Y - samples[i].Y) / span * 1000.0;
                var spd = double.Hypot(svx, svy);
                if (spd > peakSpeed)
                {
                    peakSpeed = spd;
                    peakVx = svx;
                    peakVy = svy;
                }
                if (span >= 45.0) break;
            }
        }

        var vx = avgVx;
        var vy = avgVy;
        if (avgSpeed > 1.0 && peakSpeed > avgSpeed)
        {
            var cosAngle = (avgVx * peakVx + avgVy * peakVy) / (avgSpeed * peakSpeed);
            if (cosAngle > 0.55)
            {
                // Cap peak multiplier so a single noisy delta can never explode speed
                var cappedPeakScale = Math.Min(peakSpeed, avgSpeed * 1.85) / peakSpeed;
                vx = avgVx * 0.62 + (peakVx * cappedPeakScale) * 0.38;
                vy = avgVy * 0.62 + (peakVy * cappedPeakScale) * 0.38;
            }
        }

        vx *= ThrowGain;
        vy *= ThrowGain;

        // Smooth fade only if the user visibly paused (> 48ms) right before lifting the button
        var pauseMs = Math.Max(0.0, nowMs - lastSignificantMs);
        if (pauseMs > FadeStartMs)
        {
            var fade = Math.Max(0.0, 1.0 - (pauseMs - FadeStartMs) / (StaleHoldMs - FadeStartMs));
            vx *= fade;
            vy *= fade;
        }

        var maxSpeed = MaxThrowSpeedCss * dpi;
        var speed = double.Hypot(vx, vy);
        if (speed > maxSpeed && speed > 0)
        {
            var k = maxSpeed / speed;
            vx *= k;
            vy *= k;
        }

        return new ThrowVelocity(vx, vy);
    }

    public static bool IsFlingVelocity(ThrowVelocity velocity, double dpiScale)
    {
        var dpi = Math.Max(0.5, dpiScale > 0 ? dpiScale : 1.0);
        return velocity.Speed >= FlingThresholdCss * dpi;
    }

    public static PetPhysicsBounds ComputeBounds(Rectangle workArea, double dpiScale, double petScale)
    {
        var dpi = Math.Max(0.5, dpiScale > 0 ? dpiScale : 1.0);
        var scale = Math.Clamp(petScale > 0 ? petScale : 0.82, 0.4, 1.4);

        var petCenterOffsetX = (int)Math.Round(PetCenterXCss * dpi);
        var bodyHalfW = Math.Max((int)Math.Round(48.0 * dpi), (int)Math.Round(BodyHalfWidthUnitCss * scale * dpi));
        var rawMinX = workArea.Left - petCenterOffsetX + bodyHalfW;
        var rawMaxX = workArea.Right - petCenterOffsetX - bodyHalfW;
        var minX = rawMaxX >= rawMinX ? rawMinX : (rawMinX + rawMaxX) / 2;
        var maxX = rawMaxX >= rawMinX ? rawMaxX : minX;

        var footOffsetY = (int)Math.Round(FootAnchorYCss * dpi);
        var bodyHeight = Math.Max((int)Math.Round(130.0 * dpi), (int)Math.Round(BodyHeightUnitCss * scale * dpi));
        var rawMinY = workArea.Top - (footOffsetY - bodyHeight);
        var rawMaxY = workArea.Bottom - footOffsetY;
        var minY = rawMaxY >= rawMinY ? rawMinY : (rawMinY + rawMaxY) / 2;
        var maxY = rawMaxY >= rawMinY ? rawMaxY : minY;

        return new PetPhysicsBounds(minX, maxX, minY, maxY);
    }

    /// <summary>
    /// Slightly generous visible pet body rectangle in physical screen coordinates for easy mid-flight catching.
    /// </summary>
    public static bool IsPointOverPetBody(int screenX, int screenY, int winX, int winY, double dpiScale, double petScale)
    {
        var dpi = Math.Max(0.5, dpiScale > 0 ? dpiScale : 1.0);
        var scale = Math.Clamp(petScale > 0 ? petScale : 0.82, 0.4, 1.4);
        var centerX = winX + PetCenterXCss * dpi;
        var footY = winY + FootAnchorYCss * dpi;
        var halfW = Math.Max(54.0, 102.0 * scale) * dpi;
        var bodyH = Math.Max(145.0, 320.0 * scale) * dpi;
        return screenX >= centerX - halfW &&
               screenX <= centerX + halfW &&
               screenY >= footY - bodyH &&
               screenY <= footY + 8.0 * dpi;
    }

    public static bool Step(
        ref ThrowPhysicsState state,
        PetPhysicsBounds bounds,
        double rawDt,
        double dpiScale,
        bool gravityEnabled,
        List<BounceEvent> bouncesOut)
    {
        bouncesOut.Clear();
        var dpi = Math.Max(0.5, dpiScale > 0 ? dpiScale : 1.0);
        var clampedDt = Math.Clamp(rawDt, 0.0, 0.05);
        if (clampedDt <= 0) return false;

        var substeps = clampedDt > 0.018 ? 2 : 1;
        var dt = clampedDt / substeps;
        var impactRef = StrongImpactRefCss * dpi;

        for (var s = 0; s < substeps; s++)
        {
            if (gravityEnabled)
            {
                state.Vy = Math.Clamp(
                    state.Vy + GravityCss * dpi * dt,
                    -MaxFallSpeedCss * dpi,
                    MaxFallSpeedCss * dpi);
                state.Vx *= Math.Exp(-GravityAirDrag * dt);
            }
            else
            {
                var airDamp = Math.Exp(-FloatAirDrag * dt);
                state.Vx *= airDamp;
                state.Vy *= airDamp;
            }

            state.X += state.Vx * dt;
            state.Y += state.Vy * dt;

            var wallRestitution = gravityEnabled ? GravityWallRestitution : FloatWallRestitution;
            var minWallEvent = (gravityEnabled ? GravityWallMinEventCss : FloatWallMinEventCss) * dpi;

            if (state.X <= bounds.MinX)
            {
                state.X = bounds.MinX;
                if (state.Vx < 0)
                {
                    var impact = Math.Abs(state.Vx);
                    state.Vx = impact * wallRestitution;
                    if (impact >= minWallEvent)
                    {
                        bouncesOut.Add(new BounceEvent("x", "left", impact, Math.Min(1.0, impact / impactRef)));
                    }
                }
            }
            else if (state.X >= bounds.MaxX)
            {
                state.X = bounds.MaxX;
                if (state.Vx > 0)
                {
                    var impact = Math.Abs(state.Vx);
                    state.Vx = -impact * wallRestitution;
                    if (impact >= minWallEvent)
                    {
                        bouncesOut.Add(new BounceEvent("x", "right", impact, Math.Min(1.0, impact / impactRef)));
                    }
                }
            }

            var ceilingRestitution = gravityEnabled ? GravityCeilingRestitution : FloatWallRestitution;
            if (state.Y <= bounds.MinY)
            {
                state.Y = bounds.MinY;
                if (state.Vy < 0)
                {
                    var impact = Math.Abs(state.Vy);
                    state.Vy = impact * ceilingRestitution;
                    if (impact >= minWallEvent)
                    {
                        bouncesOut.Add(new BounceEvent("y", "top", impact, Math.Min(1.0, impact / impactRef)));
                    }
                }
            }

            if (state.Y >= bounds.MaxY)
            {
                state.Y = bounds.MaxY;
                if (gravityEnabled)
                {
                    if (state.Vy > 0)
                    {
                        var impact = Math.Abs(state.Vy);
                        if (impact >= GravityFloorMinBounceCss * dpi)
                        {
                            state.Vy = -impact * GravityFloorRestitution;
                            state.Vx *= GravityFloorImpactFriction;
                            bouncesOut.Add(new BounceEvent("y", "bottom", impact, Math.Min(1.0, impact / impactRef)));
                        }
                        else
                        {
                            state.Vy = 0;
                        }
                    }

                    if (state.Vy == 0)
                    {
                        state.Vx *= Math.Exp(-GravityFloorSlideDrag * dt);
                        if (Math.Abs(state.Vx) < GravitySettleVxCss * dpi)
                        {
                            state.Vx = 0;
                            return true;
                        }
                    }
                }
                else if (state.Vy > 0)
                {
                    var impact = Math.Abs(state.Vy);
                    state.Vy = -impact * FloatWallRestitution;
                    if (impact >= minWallEvent)
                    {
                        bouncesOut.Add(new BounceEvent("y", "bottom", impact, Math.Min(1.0, impact / impactRef)));
                    }
                }
            }

            if (!gravityEnabled && double.Hypot(state.Vx, state.Vy) < FloatSettleSpeedCss * dpi)
            {
                state.Vx = 0;
                state.Vy = 0;
                return true;
            }
        }

        return false;
    }
}

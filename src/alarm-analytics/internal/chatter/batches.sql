-- One row per point with changes to look at, from the hist rows after $1 and
-- up to $2. Must give the same as Aggregate in detector.go.
-- flags: 0x80 invalid, 0x20 analog, 0x10 integrity.
WITH r AS (
  SELECT tag, time_tag, value, (flags & B'00100000') = B'00100000' AS analog,
         value - lag(value) OVER (PARTITION BY tag ORDER BY time_tag) AS step
  FROM hist
  WHERE time_tag > $1 AND time_tag <= $2
    AND (flags & B'10010000') = B'00000000'
), steps AS (
  SELECT tag, time_tag, step,
         lag(step) OVER (PARTITION BY tag ORDER BY time_tag) AS before
  FROM r WHERE step <> 0
), moved AS (
  SELECT tag, count(*) AS changes,
         count(*) FILTER (WHERE sign(step) <> sign(before)) AS turns,
         first(step, time_tag) AS first_step, last(step, time_tag) AS last_step
  FROM steps GROUP BY tag
)
SELECT r.tag, NOT bool_or(r.analog) AS digital,
       first(r.value, r.time_tag) AS first, last(r.value, r.time_tag) AS last,
       coalesce(max(m.first_step), 0) AS first_step, coalesce(max(m.last_step), 0) AS last_step,
       coalesce(max(m.changes), 0) AS changes, coalesce(max(m.turns), 0) AS turns,
       max(r.time_tag) AS last_time
FROM r LEFT JOIN moved m USING (tag)
GROUP BY r.tag

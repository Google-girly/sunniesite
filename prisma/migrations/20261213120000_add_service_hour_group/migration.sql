-- AlterTable
ALTER TABLE "ServiceHourEntry" ADD COLUMN     "groupId" TEXT;

-- CreateIndex
CREATE INDEX "ServiceHourEntry_groupId_idx" ON "ServiceHourEntry"("groupId");

-- Backfill: group events logged before this column existed (Dec 2026)
-- were saved as identical entries for several members within the same
-- request. Link each such set — same date/event/description/hours/
-- category/contact, created in the same minute, 2+ members — under one
-- groupId so it can be edited as a group.
UPDATE "ServiceHourEntry" AS e
SET "groupId" = g."groupId"
FROM (
  SELECT
    md5(concat_ws('|', "date", "event", coalesce("description", ''), "hours"::text, "category",
                  coalesce("volunteerContact", ''), date_trunc('minute', "createdAt")::text)) AS "groupId",
    "date", "event", coalesce("description", '') AS d, "hours", "category",
    coalesce("volunteerContact", '') AS vc, date_trunc('minute', "createdAt") AS m
  FROM "ServiceHourEntry"
  WHERE "createdAt" >= '2026-12-12'
  GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
  HAVING count(DISTINCT "memberId") > 1
) AS g
WHERE e."date" = g."date"
  AND e."event" = g."event"
  AND coalesce(e."description", '') = g.d
  AND e."hours" = g."hours"
  AND e."category" = g."category"
  AND coalesce(e."volunteerContact", '') = g.vc
  AND date_trunc('minute', e."createdAt") = g.m;

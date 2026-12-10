// schoolHistory.js — records and reports study time in the School Videos section.
// Study time is kept separate from the daily play limit, and is never locked.
// Both routes need a parent login, and a parent only sees their own children.
// Nothing is recorded or shown unless the parent has switched study tracking on.

const express = require('express');
const router = express.Router();
const db = require('../database');
const { requireParent } = require('../middleware/auth');
const { getConsent } = require('../utils/consent');

// India Standard Time is UTC+5:30. Days are counted in IST so "today"
// matches the child's real day (UTC would roll over at 5:30 am).
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_SECONDS_PER_WATCH = 4 * 60 * 60; // 4 hours — guards against a bug inflating totals

// "2026-12-06" for the IST calendar day of a Date
function istDay(date) {
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

// POST /api/videos/school-history — log one watch of a school lesson
router.post('/school-history', requireParent, async (req, res) => {
  try {
    const childId = parseInt(req.body.child_id, 10);
    const videoId = parseInt(req.body.school_video_id, 10);
    let seconds = Math.round(Number(req.body.duration_watched));

    if (!Number.isInteger(childId) || childId <= 0 ||
        !Number.isInteger(videoId) || videoId <= 0) {
      return res.status(400).json({ error: 'child_id and school_video_id are required' });
    }

    // The child must belong to the logged-in parent
    const [own] = await db.query(
      'SELECT id FROM children WHERE id = ? AND parent_id = ?',
      [childId, req.parent.id]
    );
    if (own.length === 0) {
      return res.status(403).json({ error: 'This child does not belong to your account' });
    }

    // Study tracking must be switched on by the parent (the default is off)
    const consent = await getConsent(req.parent.id);
    if (!consent.studyTracking) {
      return res.json({ message: 'Study tracking is off', recorded: false });
    }

    if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
    if (seconds > MAX_SECONDS_PER_WATCH) seconds = MAX_SECONDS_PER_WATCH;

    // Nothing worth saving (the child opened the lesson and left straight away)
    if (seconds === 0) {
      return res.json({ message: 'Nothing to record', recorded: false });
    }

    await db.query(
      'INSERT INTO school_watch_history (child_id, school_video_id, duration_watched) VALUES (?, ?, ?)',
      [childId, videoId, seconds]
    );

    res.json({ message: 'Study time saved', recorded: true });
  } catch (error) {
    // The foreign keys reject a lesson that does not exist
    if (error.code === 'ER_NO_REFERENCED_ROW_2') {
      return res.status(404).json({ error: 'Lesson not found' });
    }
    console.log('SCHOOL HISTORY SAVE ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// GET /api/videos/school-history/:parentId — study summary for each child of the logged-in parent.
// The id in the address is ignored: the login token decides whose summary is returned.
// While study tracking is off, every child shows zeros and tracking_enabled is false.
router.get('/school-history/:parentId', requireParent, async (req, res) => {
  try {
    const parentId = req.parent.id;

    // All of this parent's children (so a child with no study yet still shows, with zeros)
    const [children] = await db.query(
      'SELECT id, name FROM children WHERE parent_id = ? ORDER BY id',
      [parentId]
    );

    if (children.length === 0) {
      return res.json([]);
    }

    const consent = await getConsent(parentId);
    if (!consent.studyTracking) {
      return res.json(children.map((child) => ({
        child_id: child.id,
        child_name: child.name,
        tracking_enabled: false,
        today_seconds: 0,
        week_seconds: 0,
        by_subject: [],
        recent: []
      })));
    }

    // Last 8 days of watches (enough to cover 7 IST days whatever the time of day).
    const [rows] = await db.query(
      `SELECT h.child_id, h.school_video_id, h.duration_watched, h.watched_at,
              v.title, v.category, v.lesson_stage
       FROM school_watch_history h
       JOIN school_videos v ON v.id = h.school_video_id
       JOIN children c ON c.id = h.child_id
       WHERE c.parent_id = ?
         AND h.watched_at >= DATE_SUB(NOW(), INTERVAL 8 DAY)
       ORDER BY h.watched_at DESC
       LIMIT 5000`,
      [parentId]
    );

    const now = new Date();
    const todayKey = istDay(now);

    // The last 7 IST days, today included
    const weekKeys = new Set();
    for (let i = 0; i < 7; i++) {
      weekKeys.add(istDay(new Date(now.getTime() - i * 24 * 60 * 60 * 1000)));
    }

    const result = children.map((child) => {
      const mine = rows.filter((r) => r.child_id === child.id);

      let todaySeconds = 0;
      let weekSeconds = 0;
      const subjects = {}; // lowercase subject -> { subject, seconds, videoIds }

      for (const r of mine) {
        const key = istDay(new Date(r.watched_at));
        if (!weekKeys.has(key)) continue;

        weekSeconds += r.duration_watched;
        if (key === todayKey) todaySeconds += r.duration_watched;

        const name = (r.category || 'Other').toString().trim().replace(/\s+/g, ' ') || 'Other';
        const sKey = name.toLowerCase();
        if (!subjects[sKey]) subjects[sKey] = { subject: name, seconds: 0, videoIds: new Set() };
        subjects[sKey].seconds += r.duration_watched;
        subjects[sKey].videoIds.add(r.school_video_id);
      }

      const bySubject = Object.values(subjects)
        .map((s) => ({ subject: s.subject, seconds: s.seconds, lessons: s.videoIds.size }))
        .sort((a, b) => b.seconds - a.seconds);

      // rows are already newest first
      const recent = mine.slice(0, 10).map((r) => ({
        title: r.title,
        subject: r.category,
        lesson_stage: r.lesson_stage,
        duration_watched: r.duration_watched,
        watched_at: r.watched_at
      }));

      return {
        child_id: child.id,
        child_name: child.name,
        tracking_enabled: true,
        today_seconds: todaySeconds,
        week_seconds: weekSeconds,
        by_subject: bySubject,
        recent: recent
      };
    });

    res.json(result);
  } catch (error) {
    console.log('SCHOOL HISTORY LOAD ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
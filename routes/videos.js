const express = require('express');
const router = express.Router();
const db = require('../database');
const cloudinary = require('cloudinary').v2;
const { requireTeacher, requireParent, requireCreator } = require('../middleware/auth');

// Configure Cloudinary with your account credentials (server-side only, never exposed to frontend)
cloudinary.config({
  cloud_name: 'dh3whmccb',
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

// Cloudinary counts video transformations per second of video, so keep this
// minimal: quality only, no format switching (f_auto), to avoid extra copies.
function optimizeCloudinaryUrl(url) {
  if (!url) return url;
  return url.replace('/upload/', '/upload/q_auto/');
}

// ---------- School lesson helpers ----------

// The only two values allowed in school_videos.lesson_stage
const VALID_LESSON_STAGES = ['prelearn', 'postlearn'];

// Canonical subject names (same lists as the teacher portal dropdowns).
// If a teacher types one of these in any capitalisation, we store the canonical spelling.
const CANONICAL_SUBJECTS = [
  'English', 'Tamil', 'Hindi', 'Maths', 'EVS', 'Science', 'Social Science',
  'Rhymes and Stories', 'Art and Craft', 'Computer Science',
  'Physics', 'Chemistry', 'Biology', 'Accountancy', 'Commerce', 'Economics',
  'Other'
];

// Common alternative spellings that should map to a canonical subject
const SUBJECT_ALIASES = {
  'math': 'Maths',
  'mathematics': 'Maths'
};

// Lookup table: lowercase text -> canonical subject
const SUBJECT_LOOKUP = {};
CANONICAL_SUBJECTS.forEach(s => { SUBJECT_LOOKUP[s.toLowerCase()] = s; });
Object.keys(SUBJECT_ALIASES).forEach(k => { SUBJECT_LOOKUP[k] = SUBJECT_ALIASES[k]; });

// Words that stay lowercase inside a typed subject (e.g. "Arts and Crafts")
const SMALL_WORDS = new Set(['and', 'of', 'the', 'in', 'for', 'to']);

// Trim, collapse extra spaces, and fix capitals. Returns '' if nothing usable is left.
function tidySubject(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';

  const lower = cleaned.toLowerCase();
  if (SUBJECT_LOOKUP[lower]) return SUBJECT_LOOKUP[lower];

  // Typed "Other" subject: Title Case, small words stay lowercase
  return lower
    .split(' ')
    .map((word, i) =>
      i > 0 && SMALL_WORDS.has(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(' ');
}

// GET /api/videos — fetch videos with optional filters
router.get('/', async (req, res) => {
  try {
    const { age, category } = req.query;

    let query = 'SELECT * FROM videos WHERE is_approved = 1';
    let params = [];

    if (age) {
      query += ' AND age_min <= ? AND age_max >= ?';
      params.push(age, age);
    }

    if (category && category !== 'All') {
      query += ' AND category = ?';
      params.push(category);
    }

    query += ' ORDER BY created_at DESC';
    const [videos] = await db.query(query, params);

    // Apply automatic quality optimization to every video URL before sending
    const optimizedVideos = videos.map(v => ({
      ...v,
      url: optimizeCloudinaryUrl(v.url)
    }));

    res.json(optimizedVideos);

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/videos/history — log a video play (the child must belong to the logged-in parent)
router.post('/history', requireParent, async (req, res) => {
  try {
    const childId = parseInt(req.body.child_id, 10);
    const videoId = parseInt(req.body.video_id, 10);
    const durationWatched = Math.max(0, Math.round(Number(req.body.duration_watched) || 0));

    if (!Number.isInteger(childId) || childId <= 0 ||
        !Number.isInteger(videoId) || videoId <= 0) {
      return res.status(400).json({ error: 'child_id and video_id are required' });
    }

    const [own] = await db.query(
      'SELECT id FROM children WHERE id = ? AND parent_id = ?',
      [childId, req.parent.id]
    );
    if (own.length === 0) {
      return res.status(403).json({ error: 'This child does not belong to your account' });
    }

    await db.query(
      'INSERT INTO watch_history (child_id, video_id, duration_watched) VALUES (?, ?, ?)',
      [childId, videoId, durationWatched]
    );

    res.json({ message: 'Watch history saved' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/videos/history/:parentId — watch history of the logged-in parent's children.
// The id in the address is ignored: the login token decides whose history is returned.
router.get('/history/:parentId', requireParent, async (req, res) => {
  try {
    const [history] = await db.query(`
      SELECT 
        wh.id,
        wh.watched_at,
        wh.duration_watched,
        v.title,
        v.category,
        v.duration,
        v.url,
        c.name as child_name
      FROM watch_history wh
      JOIN videos v ON wh.video_id = v.id
      JOIN children c ON wh.child_id = c.id
      WHERE c.parent_id = ?
      ORDER BY wh.watched_at DESC
    `, [req.parent.id]);

    res.json(history);
  } catch (error) {
    console.log('HISTORY ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// GET /api/videos/school/:schoolId/:standardId — get school videos by standard ID
// SELECT * already returns lesson_stage and category (subject), so no change needed here
router.get('/school/:schoolId/:standardId', async (req, res) => {
  try {
    const { schoolId, standardId } = req.params;

    const [videos] = await db.query(`
      SELECT * FROM school_videos 
      WHERE school_id = ? AND standard_id = ? AND is_approved = 1
      ORDER BY created_at DESC
    `, [schoolId, standardId]);

    if (videos.length === 0) {
      return res.status(404).json({ error: 'Invalid school or class code' });
    }

    const optimizedVideos = videos.map(v => ({
      ...v,
      url: optimizeCloudinaryUrl(v.url)
    }));

    res.json(optimizedVideos);
  } catch (error) {
    console.log('SCHOOL VIDEOS ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/videos/school/link — link one of your children to a school class
router.post('/school/link', requireParent, async (req, res) => {
  try {
    const childId = parseInt(req.body.child_id, 10);
    const standardId = String(req.body.standard_id || '').trim();

    if (!Number.isInteger(childId) || childId <= 0) {
      return res.status(400).json({ error: 'child_id is required' });
    }
    if (!/^[A-Za-z0-9_]{1,50}$/.test(standardId)) {
      return res.status(400).json({ error: 'Class ID can only contain letters, numbers and underscores' });
    }

    const [own] = await db.query(
      'SELECT id FROM children WHERE id = ? AND parent_id = ?',
      [childId, req.parent.id]
    );
    if (own.length === 0) {
      return res.status(403).json({ error: 'This child does not belong to your account' });
    }

    await db.query(
      'UPDATE children SET standard_id = ? WHERE id = ? AND parent_id = ?',
      [standardId, childId, req.parent.id]
    );

    res.json({ message: 'School linked successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/videos/creator-upload — content creator uploads a video
router.post('/creator-upload', async (req, res) => {
  try {
    const { title, url, category, age_min, age_max, duration, is_short, creator_id, public_id } = req.body;

    if (!title || !url || !category || !creator_id) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const [result] = await db.query(
      `INSERT INTO videos (title, url, category, age_min, age_max, duration, is_short, is_approved, creator_id, public_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [title, url, category, age_min, age_max, duration, is_short, creator_id, public_id]
    );

    res.json({
      message: 'Video uploaded successfully',
      videoId: result.insertId
    });
  } catch (error) {
    console.log('CREATOR UPLOAD ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/videos/teacher-upload — an active teacher uploads a lesson for a class of their own school.
// The school and the teacher come from the verified login token, never from the request body.
// category = subject, lesson_stage = 'prelearn' (watch before class) or 'postlearn' (revise after class)
router.post('/teacher-upload', requireTeacher, async (req, res) => {
  try {
    const { title, url, category, standard_id, duration, public_id, lesson_stage } = req.body;
    const schoolId = req.teacher.schoolId;
    const teacherId = req.teacher.id;

    if (!title || !url || !category || !standard_id) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    // Validate the lesson stage (required, exactly one of the two allowed values)
    const stage = typeof lesson_stage === 'string' ? lesson_stage.trim().toLowerCase() : '';
    if (!VALID_LESSON_STAGES.includes(stage)) {
      return res.status(400).json({
        error: "lesson_stage is required and must be 'prelearn' or 'postlearn'"
      });
    }

    // Tidy the subject: trim, collapse spaces, fix capitals
    const subject = tidySubject(category);
    if (!subject) {
      return res.status(400).json({ error: 'Subject is required' });
    }
    if (subject.length > 50) {
      return res.status(400).json({ error: 'Subject is too long (maximum 50 characters)' });
    }

    // The class must exist in THIS teacher's school (the admin creates classes)
    const [classRows] = await db.query(
      'SELECT standard_id FROM classes WHERE school_id = ? AND standard_id = ?',
      [schoolId, String(standard_id).trim()]
    );
    if (classRows.length === 0) {
      return res.status(400).json({ error: "Please choose one of your school's classes" });
    }
    const classCode = classRows[0].standard_id; // stored with its canonical capitals

    const [result] = await db.query(
      `INSERT INTO school_videos (title, url, category, school_id, standard_id, duration, is_approved, teacher_id, public_id, lesson_stage)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [title, url, subject, schoolId, classCode, duration, teacherId, public_id, stage]
    );

    res.json({
      message: 'Video uploaded successfully',
      videoId: result.insertId
    });
  } catch (error) {
    console.log('TEACHER UPLOAD ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// GET /api/videos/my-uploads/:creatorId — list a creator's own uploaded videos
router.get('/my-uploads/:creatorId', async (req, res) => {
  try {
    const { creatorId } = req.params;

    const [videos] = await db.query(
      'SELECT * FROM videos WHERE creator_id = ? ORDER BY created_at DESC',
      [creatorId]
    );

    res.json(videos);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/videos/my-uploads/:creatorId/:videoId — creator deletes their own video
router.delete('/my-uploads/:creatorId/:videoId', async (req, res) => {
  try {
    const { creatorId, videoId } = req.params;

    // First, look up the video to get its Cloudinary public_id before deleting the row
    const [rows] = await db.query(
      'SELECT public_id FROM videos WHERE id = ? AND creator_id = ?',
      [videoId, creatorId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Video not found or you do not have permission to delete it' });
    }

    const publicId = rows[0].public_id;

    // Delete the database row
    await db.query(
      'DELETE FROM videos WHERE id = ? AND creator_id = ?',
      [videoId, creatorId]
    );

    // Delete the actual file from Cloudinary too, so storage doesn't pile up unused
    // resource_type: 'video' is required — Cloudinary defaults to 'image' otherwise
    if (publicId) {
      try {
        await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
      } catch (cloudinaryError) {
        // The database row is already deleted — log this but don't fail the whole request,
        // since the video is already gone from the app either way
        console.log('CLOUDINARY DELETE ERROR:', cloudinaryError.message);
      }
    }

    res.json({ message: 'Video deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/videos/teacher-uploads/:teacherId — a teacher's own uploaded lessons.
// Needs a login, and you can only list your own lessons.
router.get('/teacher-uploads/:teacherId', requireTeacher, async (req, res) => {
  try {
    const teacherId = parseInt(req.params.teacherId, 10);
    if (teacherId !== req.teacher.id) {
      return res.status(403).json({ error: 'You can only see your own uploads' });
    }

    const [videos] = await db.query(
      'SELECT * FROM school_videos WHERE teacher_id = ? ORDER BY created_at DESC',
      [teacherId]
    );

    res.json(videos);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/videos/teacher-uploads/:teacherId/:videoId — a teacher deletes their own lesson.
// Needs a login, and you can only delete your own lessons.
router.delete('/teacher-uploads/:teacherId/:videoId', requireTeacher, async (req, res) => {
  try {
    const teacherId = parseInt(req.params.teacherId, 10);
    const videoId = parseInt(req.params.videoId, 10);
    if (teacherId !== req.teacher.id) {
      return res.status(403).json({ error: 'You can only delete your own uploads' });
    }

    const [rows] = await db.query(
      'SELECT public_id FROM school_videos WHERE id = ? AND teacher_id = ?',
      [videoId, teacherId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Video not found or you do not have permission to delete it' });
    }

    const publicId = rows[0].public_id;

    await db.query(
      'DELETE FROM school_videos WHERE id = ? AND teacher_id = ?',
      [videoId, teacherId]
    );

    if (publicId) {
      try {
        await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
      } catch (cloudinaryError) {
        console.log('CLOUDINARY DELETE ERROR:', cloudinaryError.message);
      }
    }

    res.json({ message: 'Video deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
// Video URLs must come from this project's own Cloudinary account, so nobody can
// register an arbitrary web link as a "video" that children's phones would then play.
function isOurCloudinaryUrl(url) {
  return typeof url === 'string' && /^https?:\/\/res\.cloudinary\.com\/dh3whmccb\//.test(url);
}

// POST /api/videos/creator-upload — an active creator uploads a video to the main library.
// The creator comes from the verified login token, never from the request body.
router.post('/creator-upload', requireCreator, async (req, res) => {
  try {
    const { title, url, category, age_min, age_max, duration, is_short, public_id } = req.body;
    const creatorId = req.creator.id;

    const cleanTitle = String(title || '').trim();
    const cleanCategory = String(category || '').trim().replace(/\s+/g, ' ');

    if (!cleanTitle || !url || !cleanCategory) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    if (cleanTitle.length > 255) {
      return res.status(400).json({ error: 'Title is too long (maximum 255 characters)' });
    }
    if (cleanCategory.length > 50) {
      return res.status(400).json({ error: 'Category is too long (maximum 50 characters)' });
    }
    if (!isOurCloudinaryUrl(url)) {
      return res.status(400).json({ error: 'The video must be uploaded through the portal' });
    }

    const minAge = Number(age_min);
    const maxAge = Number(age_max);
    if (!Number.isInteger(minAge) || !Number.isInteger(maxAge) ||
        minAge < 1 || maxAge > 7 || minAge > maxAge) {
      return res.status(400).json({
        error: 'Ages must be whole numbers from 1 to 7, and the minimum cannot be above the maximum'
      });
    }

    const isShortFlag = (is_short === 1 || is_short === true || is_short === '1') ? 1 : 0;
    const seconds = Math.round(Number(duration));
    const durationValue = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
    const publicIdValue = typeof public_id === 'string' ? public_id.slice(0, 255) : null;

    const [result] = await db.query(
      `INSERT INTO videos (title, url, category, age_min, age_max, duration, is_short, is_approved, creator_id, public_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [cleanTitle, url, cleanCategory, minAge, maxAge, durationValue, isShortFlag, creatorId, publicIdValue]
    );

    res.json({
      message: 'Video uploaded successfully',
      videoId: result.insertId
    });
  } catch (error) {
    console.log('CREATOR UPLOAD ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/videos/teacher-upload — an active teacher uploads a lesson for a class of their own school.
// The school and the teacher come from the verified login token, never from the request body.
// category = subject, lesson_stage = 'prelearn' (watch before class) or 'postlearn' (revise after class)
router.post('/teacher-upload', requireTeacher, async (req, res) => {
  try {
    const { title, url, category, standard_id, duration, public_id, lesson_stage } = req.body;
    const schoolId = req.teacher.schoolId;
    const teacherId = req.teacher.id;

    if (!title || !url || !category || !standard_id) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    if (!isOurCloudinaryUrl(url)) {
      return res.status(400).json({ error: 'The video must be uploaded through the portal' });
    }

    // Validate the lesson stage (required, exactly one of the two allowed values)
    const stage = typeof lesson_stage === 'string' ? lesson_stage.trim().toLowerCase() : '';
    if (!VALID_LESSON_STAGES.includes(stage)) {
      return res.status(400).json({
        error: "lesson_stage is required and must be 'prelearn' or 'postlearn'"
      });
    }

    // Tidy the subject: trim, collapse spaces, fix capitals
    const subject = tidySubject(category);
    if (!subject) {
      return res.status(400).json({ error: 'Subject is required' });
    }
    if (subject.length > 50) {
      return res.status(400).json({ error: 'Subject is too long (maximum 50 characters)' });
    }

    // The class must exist in THIS teacher's school (the admin creates classes)
    const [classRows] = await db.query(
      'SELECT standard_id FROM classes WHERE school_id = ? AND standard_id = ?',
      [schoolId, String(standard_id).trim()]
    );
    if (classRows.length === 0) {
      return res.status(400).json({ error: "Please choose one of your school's classes" });
    }
    const classCode = classRows[0].standard_id; // stored with its canonical capitals

    const [result] = await db.query(
      `INSERT INTO school_videos (title, url, category, school_id, standard_id, duration, is_approved, teacher_id, public_id, lesson_stage)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [title, url, subject, schoolId, classCode, duration, teacherId, public_id, stage]
    );

    res.json({
      message: 'Video uploaded successfully',
      videoId: result.insertId
    });
  } catch (error) {
    console.log('TEACHER UPLOAD ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// GET /api/videos/my-uploads/:creatorId — a creator's own uploaded videos.
// Needs a creator login, and you can only list your own videos.
router.get('/my-uploads/:creatorId', requireCreator, async (req, res) => {
  try {
    const creatorId = parseInt(req.params.creatorId, 10);
    if (creatorId !== req.creator.id) {
      return res.status(403).json({ error: 'You can only see your own uploads' });
    }

    const [videos] = await db.query(
      'SELECT * FROM videos WHERE creator_id = ? ORDER BY created_at DESC',
      [creatorId]
    );

    res.json(videos);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/videos/my-uploads/:creatorId/:videoId — a creator deletes their own video.
// Needs a creator login, and you can only delete your own videos.
router.delete('/my-uploads/:creatorId/:videoId', requireCreator, async (req, res) => {
  try {
    const creatorId = parseInt(req.params.creatorId, 10);
    const videoId = parseInt(req.params.videoId, 10);
    if (creatorId !== req.creator.id) {
      return res.status(403).json({ error: 'You can only delete your own uploads' });
    }

    // First, look up the video to get its Cloudinary public_id before deleting the row
    const [rows] = await db.query(
      'SELECT public_id FROM videos WHERE id = ? AND creator_id = ?',
      [videoId, creatorId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Video not found or you do not have permission to delete it' });
    }

    const publicId = rows[0].public_id;

    // Delete the database row
    await db.query(
      'DELETE FROM videos WHERE id = ? AND creator_id = ?',
      [videoId, creatorId]
    );

    // Delete the actual file from Cloudinary too, so storage doesn't pile up unused
    // resource_type: 'video' is required — Cloudinary defaults to 'image' otherwise
    if (publicId) {
      try {
        await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
      } catch (cloudinaryError) {
        // The database row is already deleted — log this but don't fail the whole request,
        // since the video is already gone from the app either way
        console.log('CLOUDINARY DELETE ERROR:', cloudinaryError.message);
      }
    }

    res.json({ message: 'Video deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/videos/teacher-uploads/:teacherId — a teacher's own uploaded lessons.
// Needs a login, and you can only list your own lessons.
router.get('/teacher-uploads/:teacherId', requireTeacher, async (req, res) => {
  try {
    const teacherId = parseInt(req.params.teacherId, 10);
    if (teacherId !== req.teacher.id) {
      return res.status(403).json({ error: 'You can only see your own uploads' });
    }

    const [videos] = await db.query(
      'SELECT * FROM school_videos WHERE teacher_id = ? ORDER BY created_at DESC',
      [teacherId]
    );

    res.json(videos);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/videos/teacher-uploads/:teacherId/:videoId — a teacher deletes their own lesson.
// Needs a login, and you can only delete your own lessons.
router.delete('/teacher-uploads/:teacherId/:videoId', requireTeacher, async (req, res) => {
  try {
    const teacherId = parseInt(req.params.teacherId, 10);
    const videoId = parseInt(req.params.videoId, 10);
    if (teacherId !== req.teacher.id) {
      return res.status(403).json({ error: 'You can only delete your own uploads' });
    }

    const [rows] = await db.query(
      'SELECT public_id FROM school_videos WHERE id = ? AND teacher_id = ?',
      [videoId, teacherId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Video not found or you do not have permission to delete it' });
    }

    const publicId = rows[0].public_id;

    await db.query(
      'DELETE FROM school_videos WHERE id = ? AND teacher_id = ?',
      [videoId, teacherId]
    );

    if (publicId) {
      try {
        await cloudinary.uploader.destroy(publicId, { resource_type: 'video' });
      } catch (cloudinaryError) {
        console.log('CLOUDINARY DELETE ERROR:', cloudinaryError.message);
      }
    }

    res.json({ message: 'Video deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
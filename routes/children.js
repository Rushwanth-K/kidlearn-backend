// children.js — a parent's child profiles.
// Every route needs a parent login, and a parent can only touch their own children.

const express = require('express');
const router = express.Router();
const db = require('../database');
const { requireParent } = require('../middleware/auth');

router.use(requireParent);

// Deletes everything a child's activity leaves behind. The profile itself is not touched.
// Safe to run again: if one step fails, the parent can simply try again.
async function deleteChildActivity(childId) {
  const [history] = await db.query('DELETE FROM watch_history WHERE child_id = ?', [childId]);
  const [study] = await db.query('DELETE FROM school_watch_history WHERE child_id = ?', [childId]);
  const [screen] = await db.query('DELETE FROM screen_time WHERE child_id = ?', [childId]);
  return {
    watch_history: history.affectedRows,
    study_sessions: study.affectedRows,
    screen_time_days: screen.affectedRows
  };
}

// Returns true if the child belongs to the logged-in parent
async function ownsChild(childId, parentId) {
  const [rows] = await db.query(
    'SELECT id FROM children WHERE id = ? AND parent_id = ?',
    [childId, parentId]
  );
  return rows.length > 0;
}

// POST /api/children/add — parent adds a child profile (attached to the logged-in parent)
router.post('/add', async (req, res) => {
  try {
    const { name, age, pin, interests, avatar } = req.body;

    const cleanName = String(name || '').trim();
    const cleanAge = Number(age);
    if (!cleanName) {
      return res.status(400).json({ error: 'Child name is required' });
    }
    if (!Number.isInteger(cleanAge) || cleanAge < 1 || cleanAge > 18) {
      return res.status(400).json({ error: 'Please enter a valid age' });
    }

    const [result] = await db.query(
      'INSERT INTO children (parent_id, name, age, pin, interests, avatar) VALUES (?, ?, ?, ?, ?, ?)',
      [req.parent.id, cleanName, cleanAge, pin || '0000', interests || '', avatar || 1]
    );

    res.json({
      message: 'Child profile created successfully',
      childId: result.insertId
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// GET /api/children/:parentId — all children of the logged-in parent.
// The id in the address is ignored: the login token decides whose children are returned.
router.get('/:parentId', async (req, res) => {
  try {
    const [children] = await db.query(
      'SELECT * FROM children WHERE parent_id = ?',
      [req.parent.id]
    );
    res.json(children);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/children/:childId — update one of your own children
router.put('/:childId', async (req, res) => {
  try {
    const childId = parseInt(req.params.childId, 10);
    if (!Number.isInteger(childId) || childId <= 0) {
      return res.status(400).json({ error: 'Invalid child' });
    }

    if (!(await ownsChild(childId, req.parent.id))) {
      return res.status(404).json({ error: 'Child not found' });
    }

    const { name, age, interests, avatar } = req.body;

    await db.query(
      'UPDATE children SET name = ?, age = ?, interests = ?, avatar = ? WHERE id = ? AND parent_id = ?',
      [name, age, interests, avatar, childId, req.parent.id]
    );

    res.json({ message: 'Child profile updated' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/children/:childId/activity — delete a child's watch history, study sessions
// and screen-time records. The profile (name, age) stays.
router.delete('/:childId/activity', async (req, res) => {
  try {
    const childId = parseInt(req.params.childId, 10);
    if (!Number.isInteger(childId) || childId <= 0) {
      return res.status(400).json({ error: 'Invalid child' });
    }

    if (!(await ownsChild(childId, req.parent.id))) {
      return res.status(404).json({ error: 'Child not found' });
    }

    const deleted = await deleteChildActivity(childId);
    res.json({ message: 'Activity history deleted', deleted: deleted });
  } catch (error) {
    console.log('DELETE ACTIVITY ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/children/:childId — delete one of your own children, with all their activity data
router.delete('/:childId', async (req, res) => {
  try {
    const childId = parseInt(req.params.childId, 10);
    if (!Number.isInteger(childId) || childId <= 0) {
      return res.status(400).json({ error: 'Invalid child' });
    }

    if (!(await ownsChild(childId, req.parent.id))) {
      return res.status(404).json({ error: 'Child not found' });
    }

    await deleteChildActivity(childId);
    await db.query('DELETE FROM children WHERE id = ? AND parent_id = ?', [childId, req.parent.id]);
    res.json({ message: 'Child profile deleted' });
  } catch (error) {
    console.log('DELETE CHILD ERROR:', error.message);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
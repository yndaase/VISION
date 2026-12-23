/* =====================================================
   ENTERPRISE DASHBOARD JAVASCRIPT
   School administration functionality
   ===================================================== */

let currentSection = 'overview';
let students = [];
let teachers = [];
let classes = [];
let savedClasses = [];
let institutionQuizzes = [];
let studentStatsMap = {};

/**
 * Safely escape HTML text
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeId(value) {
  return String(value || '').trim().toLowerCase();
}

function getInstitutionKeys(session) {
  if (!session) return [];
  return [...new Set([
    normalizeId(session.institutionId),
    normalizeId(session.schoolCode)
  ].filter(Boolean))];
}

function matchesInstitution(user, session) {
  if (!session) return false;
  const sessionRole = normalizeId(session.role);
  const sessionKeys = getInstitutionKeys(session);
  // System admin without an institutionId can view all enterprise records
  if (sessionRole === 'admin' && sessionKeys.length === 0) return true;
  if (sessionKeys.length === 0) return false;

  const userKeys = [
    normalizeId(user.institutionId),
    normalizeId(user.schoolCode)
  ].filter(Boolean);
  return userKeys.some(k => sessionKeys.includes(k));
}

function getStudentStats(email) {
  const key = normalizeId(email);
  if (studentStatsMap[key]) return studentStatsMap[key];
  try {
    const raw = localStorage.getItem(`waec_stats_${email}`) || localStorage.getItem(`waec_stats_${key}`);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return { answered: 0, correct: 0 };
}

function getClassesStorageKey(session) {
  const id = session?.institutionId || session?.schoolCode || 'default';
  return `classes_${id}`;
}

function formatRelativeTime(timestamp) {
  if (!timestamp) return 'Recently';
  const date = typeof timestamp === 'number' ? new Date(timestamp) : new Date(timestamp);
  if (Number.isNaN(date.getTime())) return 'Recently';
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
}

function buildSyncedClasses(session) {
  const classMap = new Map();

  // 1. Add explicitly created classes first
  savedClasses.forEach(cls => {
    const name = String(cls.name || '').trim();
    if (!name) return;
    classMap.set(name.toLowerCase(), {
      ...cls,
      id: cls.id || `cls-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name,
      studentList: [],
      isAutoDerived: false
    });
  });

  // 2. Merge classes found on students so every student class stays synced
  students.forEach(student => {
    const className = String(student.class || '').trim();
    if (!className || className.toLowerCase() === 'not assigned') return;
    const key = className.toLowerCase();
    if (!classMap.has(key)) {
      classMap.set(key, {
        id: `auto-${key.replace(/[^a-z0-9]+/g, '-')}`,
        name: className,
        description: 'Synced from enrolled students',
        teacherEmail: '',
        teacherName: '',
        studentList: [],
        isAutoDerived: true,
        createdAt: student.createdAt || Date.now()
      });
    }
    classMap.get(key).studentList.push(student);
  });

  // 3. Also attach explicit student counts & teacher info
  classes = Array.from(classMap.values()).map(cls => {
    const matchedTeacher = cls.teacherEmail
      ? teachers.find(t => normalizeId(t.email) === normalizeId(cls.teacherEmail))
      : null;
    return {
      ...cls,
      students: cls.studentList.length,
      teacherName: matchedTeacher ? (matchedTeacher.name || matchedTeacher.email) : (cls.teacherName || 'Unassigned')
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function getTeacherClassesList(teacher) {
  const emailLower = normalizeId(teacher.email);
  const matched = classes.filter(c => normalizeId(c.teacherEmail) === emailLower);
  if (matched.length > 0) return matched;
  if (Array.isArray(teacher.classes)) {
    return teacher.classes.map(name => ({ name: String(name), students: students.filter(s => normalizeId(s.class) === normalizeId(name)).length }));
  }
  return [];
}

function getTeacherClassCount(teacher) {
  const matched = getTeacherClassesList(teacher);
  if (matched.length > 0) return matched.length;
  if (typeof teacher.classes === 'number') return teacher.classes;
  return 0;
}

function getTeacherQuizCount(teacher) {
  const emailLower = normalizeId(teacher.email);
  return institutionQuizzes.filter(q => normalizeId(q.teacherEmail || q.createdBy) === emailLower).length;
}

/**
 * Initialize dashboard on page load
 */
document.addEventListener('DOMContentLoaded', async () => {
  loadUserSession();
  
  // Wait for Firebase Auth to be ready before loading data
  if (typeof window.waitForAuth === 'function') {
    console.log('[Enterprise Dashboard] Waiting for Firebase Auth...');
    await window.waitForAuth(5000);
    console.log('[Enterprise Dashboard] Firebase Auth ready');
  }
  
  await loadDashboardData();
  setupNavigation();
  setupEventListeners();
});

/**
 * Refresh dashboard data (can be called manually)
 */
window.refreshDashboard = async function(showToast = false) {
  const btn = document.getElementById('refreshDashBtn');
  if (btn) {
    btn.disabled = true;
    btn.style.opacity = '0.6';
  }
  try {
    console.log('[Enterprise Dashboard] Manual refresh triggered');
    await loadDashboardData(true);
    console.log('[Enterprise Dashboard] Refresh complete');
    if (showToast) {
      showSuccessNotification(`Synced: ${students.length} students, ${teachers.length} teachers`);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.style.opacity = '';
    }
  }
};

/**
 * Load user session and display info
 */
function loadUserSession() {
  const session = getSession();
  if (!session) {
    window.location.href = '/enterprise-login.html';
    return;
  }

  // Update user info in header
  const userName = document.getElementById('userName');
  const userAvatar = document.getElementById('userAvatar');
  
  if (userName) {
    userName.textContent = session.name || 'Administrator';
  }
  
  if (userAvatar) {
    const initial = (session.name || 'A').charAt(0).toUpperCase();
    userAvatar.textContent = initial;
  }

  // Update school name
  const schoolName = document.getElementById('schoolName');
  if (schoolName && session.schoolName) {
    schoolName.textContent = session.schoolName;
  }

  // Update settings fields
  const settingsSchoolName = document.getElementById('settingsSchoolName');
  const settingsInstitutionCode = document.getElementById('settingsInstitutionCode');
  
  if (settingsSchoolName && session.schoolName) {
    settingsSchoolName.value = session.schoolName;
  }
  
  if (settingsInstitutionCode && (session.schoolCode || session.institutionId)) {
    settingsInstitutionCode.value = session.schoolCode || session.institutionId;
  }
}

/**
 * Get session from storage
 */
function getSession() {
  try {
    const sessionData = sessionStorage.getItem('waec_session') || localStorage.getItem('waec_session');
    return sessionData ? JSON.parse(sessionData) : null;
  } catch (error) {
    console.error('Error getting session:', error);
    return null;
  }
}

/**
 * Sync every view in the dashboard from the current in-memory data
 */
function syncAllViews() {
  const session = getSession();
  buildSyncedClasses(session);
  updateClassFilterOptions();
  updateDashboardStats();
  renderOverviewActivity();
  renderStudentsTable();
  renderTeachersTable();
  renderClassesGrid();
  renderAnalytics();
  renderQuizzesSection();
}

/**
 * Load dashboard data from Firebase/localStorage
 */
async function loadDashboardData(forceRefresh = false) {
  const session = getSession();
  if (!session) return;

  console.log('[Enterprise Dashboard] Loading data for institution:', session.institutionId || session.schoolCode);

  try {
    let allUsers = [];
    let localUsers = [];
    try {
      localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
    } catch (e) {
      localUsers = [];
    }

    // Try Firestore first; fall back to localStorage if unavailable or empty
    if (typeof window.fbGetAllUsers === 'function') {
      try {
        console.log('[Enterprise Dashboard] Fetching all users from Firestore...');
        const cloudUsers = await window.fbGetAllUsers();
        console.log('[Enterprise Dashboard] Total users fetched from Firestore:', cloudUsers.length);
        if (Array.isArray(cloudUsers) && cloudUsers.length > 0) {
          allUsers = cloudUsers;
          localStorage.setItem('waec_users', JSON.stringify(cloudUsers));
        } else if (localUsers.length > 0) {
          console.warn('[Enterprise Dashboard] Firestore returned empty list; falling back to localStorage cache.');
          allUsers = localUsers;
        }
      } catch (fbErr) {
        console.warn('[Enterprise Dashboard] Firestore fetch failed, using localStorage fallback:', fbErr.message);
        allUsers = localUsers;
      }
    } else {
      console.warn('[Enterprise Dashboard] Firebase not available, using localStorage fallback');
      allUsers = localUsers;
    }

    // Deduplicate users by lowercased email
    const userMap = new Map();
    allUsers.forEach(u => {
      if (!u || !u.email) return;
      userMap.set(normalizeId(u.email), u);
    });
    const dedupedUsers = Array.from(userMap.values());

    // Filter enterprise students strictly for this institution
    students = dedupedUsers.filter(u => {
      const isEnterpriseStudent = normalizeId(u.role) === 'enterprise-student';
      return isEnterpriseStudent && matchesInstitution(u, session);
    });

    // Filter teachers strictly (role === 'teacher', NOT counting enterprise admins as teachers)
    teachers = dedupedUsers.filter(u => {
      const isTeacher = normalizeId(u.role) === 'teacher';
      return isTeacher && matchesInstitution(u, session);
    });

    console.log('[Enterprise Dashboard] ✅ Synced counts:', {
      students: students.length,
      teachers: teachers.length
    });

    // Load saved classes
    try {
      savedClasses = JSON.parse(localStorage.getItem(getClassesStorageKey(session)) || '[]');
      if (!Array.isArray(savedClasses)) savedClasses = [];
    } catch (e) {
      savedClasses = [];
    }

    // Load real student stats from Firestore in parallel (with localStorage fallback)
    studentStatsMap = {};
    if (typeof window.pullStateFromCloud === 'function' && students.length > 0) {
      await Promise.allSettled(
        students.map(async student => {
          const emailLower = normalizeId(student.email);
          try {
            const cloudData = await window.pullStateFromCloud(emailLower);
            if (cloudData && cloudData.stats) {
              studentStatsMap[emailLower] = cloudData.stats;
            }
          } catch (e) {
            // Silently fall back to localStorage stats
          }
        })
      );
    }

    // Load published quizzes for this institution (for Quizzes tab & Teacher profiles)
    institutionQuizzes = [];
    if (typeof window.fbGetPublishedQuizzes === 'function') {
      try {
        const instKey = session.institutionId || session.schoolCode;
        const quizzes = await window.fbGetPublishedQuizzes(instKey);
        if (Array.isArray(quizzes)) institutionQuizzes = quizzes;
      } catch (e) {
        console.warn('[Enterprise Dashboard] Could not load quizzes:', e.message);
      }
    }

    // Sync every section, badge, stat, filter, and modal source
    syncAllViews();

  } catch (error) {
    console.error('[Enterprise Dashboard] Error loading dashboard data:', error);
    showErrorNotification('Failed to load dashboard data. Please refresh the page.');
  }
}

/**
 * Dynamically populate class filter dropdown from actual students & classes
 */
function updateClassFilterOptions() {
  const select = document.getElementById('classFilter');
  if (!select) return;
  const previous = select.value;
  const classNames = [...new Set(classes.map(c => c.name))].sort((a, b) => a.localeCompare(b));

  select.innerHTML = `<option value="">All Classes (${students.length})</option>` +
    classNames.map(name => {
      const count = students.filter(s => normalizeId(s.class) === normalizeId(name)).length;
      return `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${count})</option>`;
    }).join('');

  if (previous && classNames.includes(previous)) {
    select.value = previous;
  }
}

/**
 * Update dashboard statistics (all derived from real students, teachers, classes & stats)
 */
function updateDashboardStats() {
  const now = Date.now();
  const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;
  const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

  document.getElementById('totalStudents').textContent = students.length;
  document.getElementById('totalTeachers').textContent = teachers.length;
  document.getElementById('totalClasses').textContent = classes.length;
  document.getElementById('studentCount').textContent = students.length;
  document.getElementById('teacherCount').textContent = teachers.length;

  // Students delta
  const newStudentsMonth = students.filter(s => s.createdAt && (now - Number(s.createdAt)) <= THIRTY_DAYS).length;
  const studentsChangeEl = document.getElementById('studentsChange');
  if (studentsChangeEl) {
    studentsChangeEl.className = `ent-dash-stat-change ${newStudentsMonth > 0 ? 'positive' : 'neutral'}`;
    studentsChangeEl.textContent = students.length === 0
      ? 'No students yet'
      : (newStudentsMonth > 0 ? `+${newStudentsMonth} this month` : `${students.length} enrolled`);
  }

  // Teachers delta / subjects
  const newTeachersWeek = teachers.filter(t => t.createdAt && (now - Number(t.createdAt)) <= SEVEN_DAYS).length;
  const uniqueSubjects = new Set(
    teachers.map(t => (t.subject || '').trim()).filter(s => s && s.toLowerCase() !== 'not assigned')
  ).size;
  const teachersChangeEl = document.getElementById('teachersChange');
  if (teachersChangeEl) {
    teachersChangeEl.className = `ent-dash-stat-change ${newTeachersWeek > 0 ? 'positive' : 'neutral'}`;
    teachersChangeEl.textContent = teachers.length === 0
      ? 'No teachers yet'
      : (newTeachersWeek > 0 ? `+${newTeachersWeek} this week` : (uniqueSubjects > 0 ? `${uniqueSubjects} subject${uniqueSubjects === 1 ? '' : 's'}` : `${teachers.length} active`));
  }

  // Classes subtitle
  const assignedStudents = students.filter(s => s.class && s.class.trim() && s.class.toLowerCase() !== 'not assigned').length;
  const classesChangeEl = document.getElementById('classesChange');
  if (classesChangeEl) {
    classesChangeEl.className = 'ent-dash-stat-change neutral';
    classesChangeEl.textContent = classes.length === 0
      ? 'None created yet'
      : `${assignedStudents} student${assignedStudents === 1 ? '' : 's'} assigned`;
  }

  // Calculate average performance from synced student stats
  let totalPerformance = 0;
  let performanceCount = 0;

  students.forEach(student => {
    const stats = getStudentStats(student.email);
    if (stats && stats.answered > 0) {
      totalPerformance += (stats.correct / stats.answered) * 100;
      performanceCount++;
    }
  });

  const avgPerformance = performanceCount > 0 ? Math.round(totalPerformance / performanceCount) : 0;
  document.getElementById('avgPerformance').textContent = avgPerformance + '%';

  const performanceChangeEl = document.getElementById('performanceChange');
  if (performanceChangeEl) {
    performanceChangeEl.className = `ent-dash-stat-change ${performanceCount > 0 ? 'positive' : 'neutral'}`;
    performanceChangeEl.textContent = performanceCount > 0
      ? `${performanceCount} of ${students.length} active`
      : 'No quiz data yet';
  }
}

/**
 * Render real recent activity on Overview from actual students, teachers, and classes
 */
function buildActivityItems() {
  const items = [];

  students.forEach(s => {
    items.push({
      type: 'student',
      color: 'blue',
      title: 'Student enrolled',
      desc: `${s.name || s.email}${s.class && s.class !== 'Not assigned' ? ` joined ${s.class}` : ''}`,
      time: Number(s.createdAt) || new Date(s.lastUpdated || 0).getTime() || 0
    });
  });

  teachers.forEach(t => {
    items.push({
      type: 'teacher',
      color: 'purple',
      title: 'Teacher added',
      desc: `${t.name || t.email}${t.subject && t.subject !== 'Not assigned' ? ` (${t.subject})` : ''}`,
      time: Number(t.createdAt) || new Date(t.lastUpdated || 0).getTime() || 0
    });
  });

  savedClasses.forEach(c => {
    items.push({
      type: 'class',
      color: 'green',
      title: 'Class created',
      desc: `${c.name}${c.teacherName ? ` • ${c.teacherName}` : ''}`,
      time: Number(c.createdAt) || 0
    });
  });

  return items.sort((a, b) => b.time - a.time).slice(0, 6);
}

function renderActivityHtml(items) {
  if (items.length === 0) {
    return `
      <div style="text-align:center;padding:2rem;color:var(--text-muted);">
        <p style="margin:0 0 0.25rem 0;font-weight:600;">No activity yet</p>
        <span style="font-size:0.85rem;">Add students, teachers, or classes to see live institutional activity.</span>
      </div>
    `;
  }

  return items.map(item => `
    <div class="ent-dash-activity-item">
      <div class="ent-dash-activity-icon ${item.color}">
        ${item.type === 'student'
          ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><polyline points="17 11 19 13 23 9"/></svg>'
          : item.type === 'teacher'
            ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'
            : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>'
        }
      </div>
      <div class="ent-dash-activity-content">
        <div class="ent-dash-activity-title">${escapeHtml(item.title)}</div>
        <div class="ent-dash-activity-desc">${escapeHtml(item.desc)}</div>
        <div class="ent-dash-activity-time">${escapeHtml(formatRelativeTime(item.time))}</div>
      </div>
    </div>
  `).join('');
}

function renderOverviewActivity() {
  const container = document.getElementById('activityList');
  if (!container) return;
  container.innerHTML = renderActivityHtml(buildActivityItems());
}

/**
 * Render Quizzes section with real synced quizzes if available
 */
function renderQuizzesSection() {
  const container = document.getElementById('quizzesContainer');
  if (!container) return;

  if (!institutionQuizzes || institutionQuizzes.length === 0) {
    container.className = 'ent-dash-analytics-placeholder';
    container.innerHTML = `
      <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      <p>No published quizzes yet</p>
      <span>Use the Quiz Builder to create assessments for your ${students.length} student${students.length === 1 ? '' : 's'} and ${teachers.length} teacher${teachers.length === 1 ? '' : 's'}</span>
    `;
    return;
  }

  container.className = 'ent-dash-classes-grid';
  container.innerHTML = institutionQuizzes.map(q => `
    <div style="padding:1.5rem;background:var(--bg-card);border:1px solid var(--border);border-radius:16px;">
      <h3 style="font-size:1.1rem;font-weight:800;color:var(--text-primary);margin-bottom:0.5rem;">${escapeHtml(q.title || 'Untitled Quiz')}</h3>
      <p style="font-size:0.85rem;color:var(--text-secondary);margin-bottom:1rem;">${escapeHtml(q.subject || 'General')} • ${(q.questions || []).length} questions</p>
      <span style="padding:0.25rem 0.65rem;background:rgba(16,185,129,0.1);color:#10b981;border-radius:6px;font-size:0.75rem;font-weight:700;">Published</span>
    </div>
  `).join('');
}

/**
 * Setup navigation between sections
 */
function setupNavigation() {
  const navItems = document.querySelectorAll('.ent-dash-nav-item');
  
  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      
      const section = item.dataset.section;
      if (!section) return;

      // Update active nav item
      navItems.forEach(nav => nav.classList.remove('active'));
      item.classList.add('active');

      // Show corresponding section
      document.querySelectorAll('.ent-dash-section').forEach(sec => {
        sec.classList.remove('active');
      });
      
      const targetSection = document.getElementById(`section-${section}`);
      if (targetSection) {
        targetSection.classList.add('active');
      }

      // Update page title and breadcrumb
      const title = item.querySelector('span').textContent;
      document.getElementById('pageTitle').textContent = title;
      document.getElementById('breadcrumb').textContent = `Dashboard / ${title}`;

      currentSection = section;

      if (section === 'analytics') renderAnalytics();
      if (section === 'classes') renderClassesGrid();
      if (section === 'quizzes') renderQuizzesSection();
    });
  });
}

/**
 * Setup event listeners
 */
function setupEventListeners() {
  // Add event listeners for future functionality
}

/**
 * Render students table
 */
function renderStudentsTable(list = students) {
  const tbody = document.getElementById('studentsTableBody');
  if (!tbody) return;

  if (list.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="ent-dash-table-empty">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          <p>${students.length === 0 ? 'No students found' : 'No students match your filter'}</p>
          ${students.length === 0 ? '<button class="ent-dash-primary-btn" onclick="showAddStudentModal()">Add Your First Student</button>' : ''}
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = list.map(student => {
    const stats = getStudentStats(student.email);
    const performance = stats.answered > 0 ? Math.round((stats.correct / stats.answered) * 100) : 0;
    const safeName = escapeHtml(student.name || 'Student');
    const safeEmail = escapeHtml(student.email);
    const safeClass = escapeHtml(student.class || 'Not assigned');
    const emailArg = escapeHtml(student.email);
    
    return `
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:0.75rem;">
            <div style="width:40px;height:40px;background:linear-gradient(135deg,#3b82f6,#2563eb);border-radius:10px;display:flex;align-items:center;justify-content:center;color:white;font-weight:800;font-size:0.9rem;">
              ${escapeHtml((student.name || student.email).charAt(0).toUpperCase())}
            </div>
            <div>
              <div style="font-weight:700;color:var(--text-primary);">${safeName}</div>
              <div style="font-size:0.8rem;color:var(--text-muted);">${safeEmail}</div>
            </div>
          </div>
        </td>
        <td>${safeClass}</td>
        <td>${safeEmail}</td>
        <td>
          <div style="display:flex;align-items:center;gap:0.5rem;">
            <div style="flex:1;height:8px;background:rgba(99,102,241,0.1);border-radius:4px;overflow:hidden;">
              <div style="width:${performance}%;height:100%;background:linear-gradient(90deg,#6366f1,#8b5cf6);"></div>
            </div>
            <span style="font-weight:700;color:var(--text-primary);">${performance}%</span>
          </div>
        </td>
        <td>
          <span style="padding:0.25rem 0.75rem;background:rgba(16,185,129,0.1);color:#10b981;border-radius:6px;font-size:0.8rem;font-weight:700;">Active</span>
        </td>
        <td>
          <button onclick="viewStudent('${emailArg}')" style="padding:0.5rem 1rem;background:rgba(99,102,241,0.1);border:none;border-radius:8px;color:#6366f1;font-weight:700;cursor:pointer;">View</button>
        </td>
      </tr>
    `;
  }).join('');
}

/**
 * Render teachers table
 */
function renderTeachersTable() {
  const tbody = document.getElementById('teachersTableBody');
  if (!tbody) return;

  if (teachers.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="ent-dash-table-empty">
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
          <p>No teachers found</p>
          <button class="ent-dash-primary-btn" onclick="showAddTeacherModal()">Add Your First Teacher</button>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = teachers.map(teacher => {
    const classCount = getTeacherClassCount(teacher);
    const safeName = escapeHtml(teacher.name || 'Teacher');
    const safeEmail = escapeHtml(teacher.email);
    const safeSubject = escapeHtml(teacher.subject || 'Not assigned');
    const emailArg = escapeHtml(teacher.email);

    return `
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:0.75rem;">
            <div style="width:40px;height:40px;background:linear-gradient(135deg,#10b981,#059669);border-radius:10px;display:flex;align-items:center;justify-content:center;color:white;font-weight:800;font-size:0.9rem;">
              ${escapeHtml((teacher.name || teacher.email).charAt(0).toUpperCase())}
            </div>
            <div>
              <div style="font-weight:700;color:var(--text-primary);">${safeName}</div>
              <div style="font-size:0.8rem;color:var(--text-muted);">${safeEmail}</div>
            </div>
          </div>
        </td>
        <td>${safeSubject}</td>
        <td>${safeEmail}</td>
        <td>${classCount} ${classCount === 1 ? 'class' : 'classes'}</td>
        <td>
          <span style="padding:0.25rem 0.75rem;background:rgba(16,185,129,0.1);color:#10b981;border-radius:6px;font-size:0.8rem;font-weight:700;">Active</span>
        </td>
        <td>
          <button onclick="viewTeacher('${emailArg}')" style="padding:0.5rem 1rem;background:rgba(16,185,129,0.1);border:none;border-radius:8px;color:#10b981;font-weight:700;cursor:pointer;">View</button>
        </td>
      </tr>
    `;
  }).join('');
}

/**
 * Render classes grid
 */
function renderClassesGrid() {
  const grid = document.getElementById('classesGrid');
  if (!grid) return;

  if (classes.length === 0) {
    grid.innerHTML = `
      <div class="ent-dash-class-card-empty">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
        <p>No classes created yet</p>
        <button class="ent-dash-primary-btn" onclick="showCreateClassModal()">Create Your First Class</button>
      </div>
    `;
    return;
  }

  grid.innerHTML = classes.map(cls => {
    const studentTotal = cls.students || 0;
    return `
      <div style="padding:2rem;background:var(--bg-card);border:1px solid var(--border);border-radius:16px;">
        <h3 style="font-size:1.25rem;font-weight:800;color:var(--text-primary);margin-bottom:0.5rem;">${escapeHtml(cls.name)}</h3>
        <p style="font-size:0.9rem;color:var(--text-secondary);margin-bottom:0.75rem;">${escapeHtml(cls.description || 'No description')}</p>
        <p style="font-size:0.8rem;color:var(--text-muted);margin-bottom:1.25rem;">Teacher: <strong style="color:var(--text-primary);">${escapeHtml(cls.teacherName || 'Unassigned')}</strong></p>
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <span style="font-size:0.85rem;color:var(--text-muted);">${studentTotal} ${studentTotal === 1 ? 'student' : 'students'}</span>
          <button onclick="viewClass('${escapeHtml(cls.id)}')" style="padding:0.5rem 1rem;background:rgba(99,102,241,0.1);border:none;border-radius:8px;color:#6366f1;font-weight:700;cursor:pointer;">View</button>
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Filter students based on search and class
 */
window.filterStudents = function() {
  const searchTerm = (document.getElementById('studentSearch')?.value || '').toLowerCase();
  const classFilter = document.getElementById('classFilter')?.value || '';

  const filtered = students.filter(student => {
    const matchesSearch = !searchTerm || 
      (student.name && student.name.toLowerCase().includes(searchTerm)) ||
      (student.email || '').toLowerCase().includes(searchTerm);
    
    const matchesClass = !classFilter || normalizeId(student.class) === normalizeId(classFilter);

    return matchesSearch && matchesClass;
  });

  renderStudentsTable(filtered);
};

/**
 * Export students to CSV
 */
window.exportStudents = function() {
  if (students.length === 0) {
    showErrorNotification('No students to export');
    return;
  }
  const rows = [
    ['Name', 'Email', 'Class', 'Questions Answered', 'Correct Answers', 'Performance (%)'],
    ...students.map(s => {
      const stats = getStudentStats(s.email);
      const perf = stats.answered > 0 ? Math.round((stats.correct / stats.answered) * 100) : 0;
      return [s.name || '', s.email, s.class || 'Not assigned', stats.answered, stats.correct, perf];
    })
  ];
  const csv = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'enterprise-students.csv';
  link.click();
  URL.revokeObjectURL(link.href);
  showSuccessNotification(`Exported ${students.length} students`);
};

/**
 * Export all institutional data to JSON
 */
window.exportData = function() {
  const session = getSession();
  const payload = {
    exportedAt: new Date().toISOString(),
    schoolName: session?.schoolName || '',
    institutionId: session?.institutionId || session?.schoolCode || '',
    totals: {
      students: students.length,
      teachers: teachers.length,
      classes: classes.length,
      quizzes: institutionQuizzes.length
    },
    students: students.map(s => ({
      name: s.name,
      email: s.email,
      class: s.class || 'Not assigned',
      stats: getStudentStats(s.email)
    })),
    teachers: teachers.map(t => ({
      name: t.name,
      email: t.email,
      subject: t.subject || 'Not assigned',
      classes: getTeacherClassCount(t)
    })),
    classes: classes.map(c => ({
      name: c.name,
      description: c.description || '',
      teacher: c.teacherName || 'Unassigned',
      studentCount: c.students
    }))
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'enterprise-institution-data.json';
  link.click();
  URL.revokeObjectURL(link.href);
  showSuccessNotification('Institutional data exported');
};

/**
 * Show add student modal
 */
window.showAddStudentModal = async function() {
  const session = getSession();
  if (!session || !session.institutionId) {
    alert('Error: Institution information not found. Please log out and log back in.');
    return;
  }

  const name = prompt('Enter student full name:');
  if (!name || name.trim().length < 2) {
    if (name !== null) alert('Please enter a valid name (at least 2 characters)');
    return;
  }

  const email = prompt('Enter student email address:');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    if (email !== null) alert('Please enter a valid email address');
    return;
  }

  const password = prompt('Enter temporary password for student (min 6 characters):');
  if (!password || password.length < 6) {
    if (password !== null) alert('Password must be at least 6 characters');
    return;
  }

  const studentClass = prompt('Enter student class (e.g., Form 3A):') || 'Not assigned';

  // Show loading
  const loadingMsg = document.createElement('div');
  loadingMsg.style.cssText = `
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    background: var(--bg-card);
    padding: 2rem 3rem;
    border-radius: 16px;
    box-shadow: 0 20px 40px rgba(0,0,0,0.3);
    z-index: 10000;
    text-align: center;
    font-weight: 700;
    color: var(--text-primary);
  `;
  loadingMsg.innerHTML = `
    <div style="margin-bottom:1rem;">Creating student account...</div>
    <div style="width:40px;height:40px;border:4px solid rgba(99,102,241,0.2);border-top-color:#6366f1;border-radius:50%;margin:0 auto;animation:spin 1s linear infinite;"></div>
  `;
  document.body.appendChild(loadingMsg);

  try {
    // Check if user already exists (Firestore + localStorage)
    const normalizedEmail = email.trim().toLowerCase();
    const localCheck = JSON.parse(localStorage.getItem('waec_users') || '[]');
    let existing = localCheck.find(u => normalizeId(u.email) === normalizedEmail);
    if (!existing && typeof window.fbGetUser === 'function') {
      existing = await window.fbGetUser(normalizedEmail);
    }
    if (existing) {
      loadingMsg.remove();
      alert('Error: A user with this email already exists.');
      return;
    }

    // Hash password
    const hash = await sha256(password);

    // Create student object
    const newStudent = {
      name: name.trim(),
      email: normalizedEmail,
      emailLower: normalizedEmail,
      hash: hash,
      role: 'enterprise-student',
      institutionId: session.institutionId,
      institutionName: session.schoolName || session.institutionName || 'Institution',
      schoolCode: session.schoolCode || session.institutionId,
      schoolName: session.schoolName || session.institutionName || 'Institution',
      class: studentClass.trim() || 'Not assigned',
      provider: 'email',
      createdAt: Date.now(),
      status: 'active',
      isVerified: false,
      twoFAEnabled: false,
      lastUpdated: new Date().toISOString()
    };

    console.log('[Enterprise] Creating student:', newStudent);

    // 1. Create Firebase Auth account WITHOUT signing out the enterprise admin
    if (typeof window.fbCreateUserWithoutSignIn === 'function') {
      const authResult = await window.fbCreateUserWithoutSignIn(normalizedEmail, password);
      if (authResult && authResult.success && authResult.uid) {
        newStudent.uid = authResult.uid;
      } else if (authResult && !authResult.success) {
        console.warn('[Enterprise] Secondary Firebase Auth creation failed:', authResult.error);
      }
    } else if (typeof window.fbSignUp === 'function') {
      console.warn('[Enterprise] Secondary creator unavailable; skipping client fbSignUp to avoid logging out admin.');
    }

    // 2. Save to Firestore as the still-authenticated admin
    if (typeof window.fbSaveUser === 'function') {
      await window.fbSaveUser(newStudent);
      console.log('[Enterprise] ✅ Student saved to Firestore');
    }

    // 3. Immediately update local arrays & localStorage cache
    students.push(newStudent);
    const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
    localUsers.push(newStudent);
    localStorage.setItem('waec_users', JSON.stringify(localUsers));

    // 4. Sync EVERY view (badges, overview stats, activity, classes, class filter, analytics, table)
    syncAllViews();

    loadingMsg.remove();
    
    alert(`✅ Student account created successfully!\n\n` +
          `Name: ${newStudent.name}\n` +
          `Email: ${newStudent.email}\n` +
          `Class: ${newStudent.class}\n` +
          `Password: ${password}\n\n` +
          `📧 Share these credentials with the student.`);

  } catch (error) {
    loadingMsg.remove();
    console.error('[Enterprise] Error creating student:', error);
    alert('Error creating student account: ' + error.message);
  }
};

/**
 * Show add teacher modal
 */
window.showAddTeacherModal = async function() {
  const session = getSession();
  if (!session || !session.institutionId) {
    alert('Error: Institution information not found. Please log out and log back in.');
    return;
  }

  const name = prompt('Enter teacher full name:');
  if (!name || name.trim().length < 2) {
    if (name !== null) alert('Please enter a valid name (at least 2 characters)');
    return;
  }

  const email = prompt('Enter teacher email address:');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    if (email !== null) alert('Please enter a valid email address');
    return;
  }

  const password = prompt('Enter temporary password for teacher (min 6 characters):');
  if (!password || password.length < 6) {
    if (password !== null) alert('Password must be at least 6 characters');
    return;
  }

  const subject = prompt('Enter teacher subject (e.g., Mathematics):') || 'Not assigned';

  // Show loading
  const loadingMsg = document.createElement('div');
  loadingMsg.style.cssText = `
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    background: var(--bg-card);
    padding: 2rem 3rem;
    border-radius: 16px;
    box-shadow: 0 20px 40px rgba(0,0,0,0.3);
    z-index: 10000;
    text-align: center;
    font-weight: 700;
    color: var(--text-primary);
  `;
  loadingMsg.innerHTML = `
    <div style="margin-bottom:1rem;">Creating teacher account...</div>
    <div style="width:40px;height:40px;border:4px solid rgba(16,185,129,0.2);border-top-color:#10b981;border-radius:50%;margin:0 auto;animation:spin 1s linear infinite;"></div>
  `;
  document.body.appendChild(loadingMsg);

  try {
    // Check if user already exists (Firestore + localStorage)
    const normalizedEmail = email.trim().toLowerCase();
    const localCheck = JSON.parse(localStorage.getItem('waec_users') || '[]');
    let existing = localCheck.find(u => normalizeId(u.email) === normalizedEmail);
    if (!existing && typeof window.fbGetUser === 'function') {
      existing = await window.fbGetUser(normalizedEmail);
    }
    if (existing) {
      loadingMsg.remove();
      alert('Error: A user with this email already exists.');
      return;
    }

    // Hash password
    const hash = await sha256(password);

    // Create teacher object
    const newTeacher = {
      name: name.trim(),
      email: normalizedEmail,
      emailLower: normalizedEmail,
      hash: hash,
      role: 'teacher',
      institutionId: session.institutionId,
      institutionName: session.schoolName || session.institutionName || 'Institution',
      schoolCode: session.schoolCode || session.institutionId,
      schoolName: session.schoolName || session.institutionName || 'Institution',
      subject: subject.trim() || 'Not assigned',
      provider: 'email',
      createdAt: Date.now(),
      status: 'active',
      isVerified: false,
      twoFAEnabled: false,
      lastUpdated: new Date().toISOString()
    };

    console.log('[Enterprise] Creating teacher:', newTeacher);

    // 1. Create Firebase Auth account WITHOUT signing out the enterprise admin
    if (typeof window.fbCreateUserWithoutSignIn === 'function') {
      const authResult = await window.fbCreateUserWithoutSignIn(normalizedEmail, password);
      if (authResult && authResult.success && authResult.uid) {
        newTeacher.uid = authResult.uid;
      } else if (authResult && !authResult.success) {
        console.warn('[Enterprise] Secondary Firebase Auth creation failed:', authResult.error);
      }
    } else if (typeof window.fbSignUp === 'function') {
      console.warn('[Enterprise] Secondary creator unavailable; skipping client fbSignUp to avoid logging out admin.');
    }

    // 2. Save to Firestore as the still-authenticated admin
    if (typeof window.fbSaveUser === 'function') {
      await window.fbSaveUser(newTeacher);
      console.log('[Enterprise] ✅ Teacher saved to Firestore');
    }

    // 3. Immediately update local arrays & localStorage cache
    teachers.push(newTeacher);
    const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
    localUsers.push(newTeacher);
    localStorage.setItem('waec_users', JSON.stringify(localUsers));

    // 4. Sync EVERY view (badges, overview stats, activity, classes, analytics, table)
    syncAllViews();

    loadingMsg.remove();
    
    alert(`✅ Teacher account created successfully!\n\n` +
          `Name: ${newTeacher.name}\n` +
          `Email: ${newTeacher.email}\n` +
          `Subject: ${newTeacher.subject}\n` +
          `Password: ${password}\n\n` +
          `📧 Share these credentials with the teacher.`);

  } catch (error) {
    loadingMsg.remove();
    console.error('[Enterprise] Error creating teacher:', error);
    alert('Error creating teacher account: ' + error.message);
  }
};

// Helper function for SHA-256 hashing
async function sha256(str) {
  const buf = new TextEncoder().encode(str);
  const hashArray = new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
  return Array.from(hashArray)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Show create class modal
 */
window.showCreateClassModal = function() {
  const session = getSession();
  if (!session) return;

  const teacherOptions = teachers.length > 0
    ? teachers.map(t => `<option value="${escapeHtml(t.email)}">${escapeHtml(t.name || t.email)} (${escapeHtml(t.subject || 'Teacher')})</option>`).join('')
    : '';

  const modal = document.createElement('div');
  modal.className = 'gb-modal';
  modal.innerHTML = `
    <div class="gb-modal-content">
      <div class="gb-modal-header">
        <h2>Create Class</h2>
        <button class="gb-modal-close" onclick="this.closest('.gb-modal').remove()">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>

      <div class="gb-form-group">
        <label>Class Name *</label>
        <input type="text" id="newClassName" placeholder="e.g., Form 3 Science A" required>
      </div>

      <div class="gb-form-group">
        <label>Description</label>
        <input type="text" id="newClassDesc" placeholder="e.g., Final year WASSCE science class">
      </div>

      <div class="gb-form-group">
        <label>Assign Teacher</label>
        <select id="newClassTeacher" style="width:100%;padding:0.75rem;border:1px solid var(--border);border-radius:8px;background:var(--bg-input);color:var(--text-primary);">
          <option value="">Unassigned</option>
          ${teacherOptions}
        </select>
      </div>

      <div class="gb-modal-actions">
        <button class="gb-btn-secondary" onclick="this.closest('.gb-modal').remove()">Cancel</button>
        <button class="gb-btn-primary" onclick="saveNewClass()">Create Class</button>
      </div>
    </div>
  `;

  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });

  document.body.appendChild(modal);
};

window.saveNewClass = function() {
  const session = getSession();
  if (!session) return;

  const name = (document.getElementById('newClassName')?.value || '').trim();
  const description = (document.getElementById('newClassDesc')?.value || '').trim();
  const teacherEmail = (document.getElementById('newClassTeacher')?.value || '').trim();

  if (!name) {
    showErrorNotification('Please enter a class name');
    return;
  }

  if (savedClasses.some(c => normalizeId(c.name) === normalizeId(name))) {
    showErrorNotification('A class with this name already exists');
    return;
  }

  const matchedTeacher = teacherEmail
    ? teachers.find(t => normalizeId(t.email) === normalizeId(teacherEmail))
    : null;

  savedClasses.push({
    id: `cls-${Date.now()}`,
    name,
    description,
    teacherEmail,
    teacherName: matchedTeacher ? (matchedTeacher.name || matchedTeacher.email) : '',
    createdAt: Date.now()
  });

  localStorage.setItem(getClassesStorageKey(session), JSON.stringify(savedClasses));
  syncAllViews();
  document.querySelector('.gb-modal')?.remove();
  showSuccessNotification(`Class "${name}" created`);
};

window.deleteClass = function(id) {
  const session = getSession();
  if (!session) return;
  const cls = savedClasses.find(c => c.id === id);
  if (!cls) return;
  if (!confirm(`Delete class "${cls.name}"? Students will remain enrolled.`)) return;

  savedClasses = savedClasses.filter(c => c.id !== id);
  localStorage.setItem(getClassesStorageKey(session), JSON.stringify(savedClasses));
  syncAllViews();
  document.querySelector('.gb-modal')?.remove();
  showSuccessNotification(`Class "${cls.name}" removed`);
};

/**
 * View student details
 */
window.viewStudent = function(email) {
  const student = students.find(s => normalizeId(s.email) === normalizeId(email));
  if (!student) return;
  
  // Calculate student statistics from synced Firestore + localStorage map
  const stats = getStudentStats(student.email);
  const performance = stats.answered > 0 ? Math.round((stats.correct / stats.answered) * 100) : 0;
  const joinedLabel = student.createdAt ? new Date(student.createdAt).toLocaleDateString() : 'N/A';
  const assignedClass = classes.find(c => normalizeId(c.name) === normalizeId(student.class));
  const teacherLabel = assignedClass?.teacherName && assignedClass.teacherName !== 'Unassigned'
    ? assignedClass.teacherName
    : 'Not assigned';
  
  const gradeInfo = `
    <div style="margin-top:1.5rem;padding-top:1.5rem;border-top:1px solid var(--border);">
      <h4 style="margin:0 0 1rem 0;font-size:1rem;font-weight:800;">Class &amp; Support</h4>
      <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:1rem;">
        <div>
          <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:0.25rem;">Class Teacher</div>
          <div style="font-size:1rem;font-weight:700;color:var(--text-primary);">${escapeHtml(teacherLabel)}</div>
        </div>
        <div>
          <div style="font-size:0.8rem;color:var(--text-muted);margin-bottom:0.25rem;">Classmates</div>
          <div style="font-size:1rem;font-weight:700;color:var(--text-primary);">${assignedClass ? Math.max(0, assignedClass.students - 1) : 0}</div>
        </div>
      </div>
    </div>
  `;
  
  const modal = document.createElement('div');
  modal.className = 'gb-modal';
  modal.innerHTML = `
    <div class="gb-modal-content" style="max-width:700px;">
      <div class="gb-modal-header">
        <h2>Student Profile</h2>
        <button class="gb-modal-close" onclick="this.closest('.gb-modal').remove()">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      
      <div style="display:flex;align-items:center;gap:1.5rem;margin-bottom:2rem;">
        <div style="width:80px;height:80px;background:linear-gradient(135deg,#3b82f6,#2563eb);border-radius:16px;display:flex;align-items:center;justify-content:center;color:white;font-weight:800;font-size:2rem;">
          ${(student.name || student.email).charAt(0).toUpperCase()}
        </div>
        <div style="flex:1;">
          <h3 style="margin:0 0 0.5rem 0;font-size:1.5rem;font-weight:800;">${student.name || 'Student'}</h3>
          <div style="font-size:0.9rem;color:var(--text-muted);">${student.email}</div>
          <div style="margin-top:0.5rem;">
            <span style="padding:0.25rem 0.75rem;background:rgba(16,185,129,0.1);color:#10b981;border-radius:6px;font-size:0.8rem;font-weight:700;">Active</span>
          </div>
        </div>
      </div>
      
      <div style="display:grid;gap:1.5rem;">
        <div>
          <h4 style="margin:0 0 1rem 0;font-size:1rem;font-weight:800;">Basic Information</h4>
          <div style="display:grid;gap:0.75rem;">
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Class:</span>
              <span style="font-weight:700;">${student.class || 'Not assigned'}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Institution:</span>
              <span style="font-weight:700;">${student.institutionName || 'N/A'}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Joined:</span>
              <span style="font-weight:700;">${joinedLabel}</span>
            </div>
          </div>
        </div>
        
        <div>
          <h4 style="margin:0 0 1rem 0;font-size:1rem;font-weight:800;">Learning Statistics</h4>
          <div style="display:grid;gap:0.75rem;">
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Questions Answered:</span>
              <span style="font-weight:700;">${stats.answered}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Correct Answers:</span>
              <span style="font-weight:700;">${stats.correct}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Performance:</span>
              <span style="font-weight:700;color:#10b981;">${performance}%</span>
            </div>
          </div>
        </div>
        
        ${gradeInfo}
      </div>
      
      <div style="display:flex;gap:1rem;margin-top:2rem;padding-top:1.5rem;border-top:1px solid var(--border);">
        <button class="gb-btn-secondary" onclick="editStudent('${email}')">Edit Profile</button>
        <button class="gb-btn-secondary" onclick="resetStudentPassword('${email}')">Reset Password</button>
        <button class="gb-btn-secondary" style="margin-left:auto;color:#ef4444;" onclick="deleteStudent('${email}')">Delete Student</button>
      </div>
    </div>
  `;
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
  
  document.body.appendChild(modal);
};

/**
 * View teacher details
 */
window.viewTeacher = function(email) {
  const teacher = teachers.find(t => normalizeId(t.email) === normalizeId(email));
  if (!teacher) return;

  const teacherClasses = getTeacherClassesList(teacher);
  const teacherClassCount = getTeacherClassCount(teacher);
  const assignedStudentsCount = teacherClasses.length > 0
    ? teacherClasses.reduce((sum, c) => sum + (c.students || 0), 0)
    : students.length;
  const teacherQuizzesCount = getTeacherQuizCount(teacher);
  const joinedLabel = teacher.createdAt ? new Date(teacher.createdAt).toLocaleDateString() : 'N/A';
  
  const modal = document.createElement('div');
  modal.className = 'gb-modal';
  modal.innerHTML = `
    <div class="gb-modal-content" style="max-width:700px;">
      <div class="gb-modal-header">
        <h2>Teacher Profile</h2>
        <button class="gb-modal-close" onclick="this.closest('.gb-modal').remove()">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      
      <div style="display:flex;align-items:center;gap:1.5rem;margin-bottom:2rem;">
        <div style="width:80px;height:80px;background:linear-gradient(135deg,#10b981,#059669);border-radius:16px;display:flex;align-items:center;justify-content:center;color:white;font-weight:800;font-size:2rem;">
          ${(teacher.name || teacher.email).charAt(0).toUpperCase()}
        </div>
        <div style="flex:1;">
          <h3 style="margin:0 0 0.5rem 0;font-size:1.5rem;font-weight:800;">${teacher.name || 'Teacher'}</h3>
          <div style="font-size:0.9rem;color:var(--text-muted);">${teacher.email}</div>
          <div style="margin-top:0.5rem;">
            <span style="padding:0.25rem 0.75rem;background:rgba(16,185,129,0.1);color:#10b981;border-radius:6px;font-size:0.8rem;font-weight:700;">Active</span>
          </div>
        </div>
      </div>
      
      <div style="display:grid;gap:1.5rem;">
        <div>
          <h4 style="margin:0 0 1rem 0;font-size:1rem;font-weight:800;">Basic Information</h4>
          <div style="display:grid;gap:0.75rem;">
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Subject:</span>
              <span style="font-weight:700;">${teacher.subject || 'Not assigned'}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Institution:</span>
              <span style="font-weight:700;">${teacher.institutionName || teacher.schoolName || 'N/A'}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Joined:</span>
              <span style="font-weight:700;">${joinedLabel}</span>
            </div>
          </div>
        </div>
        
        <div>
          <h4 style="margin:0 0 1rem 0;font-size:1rem;font-weight:800;">Teaching Statistics</h4>
          <div style="display:grid;gap:0.75rem;">
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Classes:</span>
              <span style="font-weight:700;">${teacherClassCount}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Students${teacherClasses.length > 0 ? ' (assigned)' : ' (institution)'}:</span>
              <span style="font-weight:700;">${assignedStudentsCount}</span>
            </div>
            <div style="display:flex;justify-content:space-between;">
              <span style="color:var(--text-muted);">Published Quizzes:</span>
              <span style="font-weight:700;">${teacherQuizzesCount}</span>
            </div>
          </div>
        </div>
      </div>
      
      <div style="display:flex;gap:1rem;margin-top:2rem;padding-top:1.5rem;border-top:1px solid var(--border);">
        <button class="gb-btn-secondary" onclick="editTeacher('${email}')">Edit Profile</button>
        <button class="gb-btn-secondary" onclick="resetTeacherPassword('${email}')">Reset Password</button>
        <button class="gb-btn-secondary" style="margin-left:auto;color:#ef4444;" onclick="deleteTeacher('${email}')">Delete Teacher</button>
      </div>
    </div>
  `;
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
  
  document.body.appendChild(modal);
};

/**
 * View class details with synced students and assigned teacher
 */
window.viewClass = function(id) {
  const cls = classes.find(c => c.id === id);
  if (!cls) return;

  const classStudents = cls.studentList || students.filter(s => normalizeId(s.class) === normalizeId(cls.name));
  const studentRows = classStudents.length > 0
    ? classStudents.map(s => {
        const stats = getStudentStats(s.email);
        const perf = stats.answered > 0 ? Math.round((stats.correct / stats.answered) * 100) : 0;
        return `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:0.75rem;background:var(--bg-secondary);border-radius:8px;">
            <div>
              <div style="font-weight:700;color:var(--text-primary);">${escapeHtml(s.name || 'Student')}</div>
              <div style="font-size:0.8rem;color:var(--text-muted);">${escapeHtml(s.email)}</div>
            </div>
            <span style="font-weight:800;color:${perf >= 70 ? '#10b981' : '#f59e0b'};">${perf}%</span>
          </div>
        `;
      }).join('')
    : '<p style="color:var(--text-muted);margin:0;">No students assigned to this class yet.</p>';

  const modal = document.createElement('div');
  modal.className = 'gb-modal';
  modal.innerHTML = `
    <div class="gb-modal-content" style="max-width:640px;">
      <div class="gb-modal-header">
        <h2>${escapeHtml(cls.name)}</h2>
        <button class="gb-modal-close" onclick="this.closest('.gb-modal').remove()">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <p style="color:var(--text-secondary);margin-bottom:1rem;">${escapeHtml(cls.description || 'No description')}</p>
      <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:1rem;margin-bottom:1.5rem;">
        <div style="padding:1rem;background:var(--bg-secondary);border-radius:10px;">
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:0.25rem;">Assigned Teacher</div>
          <div style="font-weight:700;">${escapeHtml(cls.teacherName || 'Unassigned')}</div>
        </div>
        <div style="padding:1rem;background:var(--bg-secondary);border-radius:10px;">
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:0.25rem;">Students Enrolled</div>
          <div style="font-weight:700;">${classStudents.length}</div>
        </div>
      </div>
      <h4 style="margin:0 0 0.75rem 0;font-size:0.95rem;font-weight:800;">Enrolled Students</h4>
      <div style="display:grid;gap:0.5rem;max-height:260px;overflow-y:auto;">${studentRows}</div>
      <div style="display:flex;gap:1rem;margin-top:1.5rem;padding-top:1rem;border-top:1px solid var(--border);">
        <button class="gb-btn-secondary" onclick="this.closest('.gb-modal').remove()">Close</button>
        ${!cls.isAutoDerived ? `<button class="gb-btn-secondary" style="margin-left:auto;color:#ef4444;" onclick="deleteClass('${escapeHtml(cls.id)}')">Delete Class</button>` : ''}
      </div>
    </div>
  `;

  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });

  document.body.appendChild(modal);
};

/**
 * Save school settings
 */
window.saveSchoolSettings = function() {
  const schoolName = document.getElementById('settingsSchoolName').value;
  
  if (!schoolName) {
    alert('Please enter a school name');
    return;
  }

  const session = getSession();
  if (!session) return;

  // Update session
  session.schoolName = schoolName;
  sessionStorage.setItem('waec_session', JSON.stringify(session));
  localStorage.setItem('waec_session', JSON.stringify(session));

  // Update Firebase
  if (typeof window.fbUpdateUser === 'function') {
    window.fbUpdateUser(session.email, { schoolName: schoolName });
  }

  // Update UI
  document.getElementById('schoolName').textContent = schoolName;

  alert('School settings saved successfully!');
};

/**
 * Save branding settings
 */
window.saveBrandingSettings = function() {
  alert('Branding settings will be saved! Logo upload and color customization coming soon.');
};

/**
 * Handle logout
 */
window.handleLogout = function() {
  if (confirm('Are you sure you want to logout?')) {
    sessionStorage.removeItem('waec_session');
    localStorage.removeItem('waec_session');
    window.location.href = '/enterprise-login.html';
  }
};

/**
 * Show error notification
 */
function showErrorNotification(message) {
  // Create notification element
  const notification = document.createElement('div');
  notification.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    background: rgba(239, 68, 68, 0.95);
    color: white;
    padding: 1rem 1.5rem;
    border-radius: 12px;
    font-weight: 700;
    font-size: 0.9rem;
    box-shadow: 0 10px 25px rgba(0,0,0,0.2);
    z-index: 10000;
    animation: slideIn 0.3s ease-out;
  `;
  notification.textContent = message;
  
  document.body.appendChild(notification);
  
  // Remove after 5 seconds
  setTimeout(() => {
    notification.style.animation = 'slideOut 0.3s ease-out';
    setTimeout(() => notification.remove(), 300);
  }, 5000);
}


// =====================================================
// ADVANCED USER MANAGEMENT
// =====================================================

/**
 * Edit student profile
 */
window.editStudent = function(email) {
  const student = students.find(s => s.email === email);
  if (!student) return;
  
  // Close current modal
  document.querySelector('.gb-modal')?.remove();
  
  const modal = document.createElement('div');
  modal.className = 'gb-modal';
  modal.innerHTML = `
    <div class="gb-modal-content">
      <div class="gb-modal-header">
        <h2>Edit Student</h2>
        <button class="gb-modal-close" onclick="this.closest('.gb-modal').remove()">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      
      <div class="gb-form-group">
        <label>Full Name *</label>
        <input type="text" id="editStudentName" value="${student.name || ''}" required>
      </div>
      
      <div class="gb-form-group">
        <label>Email *</label>
        <input type="email" id="editStudentEmail" value="${student.email}" readonly style="background:var(--bg-secondary);cursor:not-allowed;">
      </div>
      
      <div class="gb-form-group">
        <label>Class</label>
        <input type="text" id="editStudentClass" value="${student.class || ''}" placeholder="e.g., Form 3A">
      </div>
      
      <div class="gb-modal-actions">
        <button class="gb-btn-secondary" onclick="this.closest('.gb-modal').remove()">Cancel</button>
        <button class="gb-btn-primary" onclick="saveStudentEdit('${email}')">Save Changes</button>
      </div>
    </div>
  `;
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
  
  document.body.appendChild(modal);
};

/**
 * Save student edits
 */
window.saveStudentEdit = async function(email) {
  const name = document.getElementById('editStudentName').value.trim();
  const studentClass = document.getElementById('editStudentClass').value.trim();
  
  if (!name) {
    showErrorNotification('Please enter student name');
    return;
  }
  
  const student = students.find(s => s.email === email);
  if (!student) return;
  
  student.name = name;
  student.class = studentClass;
  student.lastUpdated = new Date().toISOString();
  
  // Update in Firestore
  if (typeof window.fbUpdateUser === 'function') {
    await window.fbUpdateUser(email, { name, class: studentClass, lastUpdated: student.lastUpdated });
  }
  
  // Update local cache
  const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
  const index = localUsers.findIndex(u => normalizeId(u.email) === normalizeId(email));
  if (index !== -1) {
    localUsers[index] = { ...localUsers[index], name, class: studentClass, lastUpdated: student.lastUpdated };
    localStorage.setItem('waec_users', JSON.stringify(localUsers));
  }
  
  syncAllViews();
  document.querySelector('.gb-modal')?.remove();
  showSuccessNotification('Student updated successfully');
};

/**
 * Edit teacher profile
 */
window.editTeacher = function(email) {
  const teacher = teachers.find(t => t.email === email);
  if (!teacher) return;
  
  // Close current modal
  document.querySelector('.gb-modal')?.remove();
  
  const modal = document.createElement('div');
  modal.className = 'gb-modal';
  modal.innerHTML = `
    <div class="gb-modal-content">
      <div class="gb-modal-header">
        <h2>Edit Teacher</h2>
        <button class="gb-modal-close" onclick="this.closest('.gb-modal').remove()">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      
      <div class="gb-form-group">
        <label>Full Name *</label>
        <input type="text" id="editTeacherName" value="${teacher.name || ''}" required>
      </div>
      
      <div class="gb-form-group">
        <label>Email *</label>
        <input type="email" id="editTeacherEmail" value="${teacher.email}" readonly style="background:var(--bg-secondary);cursor:not-allowed;">
      </div>
      
      <div class="gb-form-group">
        <label>Subject</label>
        <input type="text" id="editTeacherSubject" value="${teacher.subject || ''}" placeholder="e.g., Mathematics">
      </div>
      
      <div class="gb-modal-actions">
        <button class="gb-btn-secondary" onclick="this.closest('.gb-modal').remove()">Cancel</button>
        <button class="gb-btn-primary" onclick="saveTeacherEdit('${email}')">Save Changes</button>
      </div>
    </div>
  `;
  
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.remove();
  });
  
  document.body.appendChild(modal);
};

/**
 * Save teacher edits
 */
window.saveTeacherEdit = async function(email) {
  const name = document.getElementById('editTeacherName').value.trim();
  const subject = document.getElementById('editTeacherSubject').value.trim();
  
  if (!name) {
    showErrorNotification('Please enter teacher name');
    return;
  }
  
  const teacher = teachers.find(t => t.email === email);
  if (!teacher) return;
  
  teacher.name = name;
  teacher.subject = subject;
  teacher.lastUpdated = new Date().toISOString();
  
  // Update in Firestore
  if (typeof window.fbUpdateUser === 'function') {
    await window.fbUpdateUser(email, { name, subject, lastUpdated: teacher.lastUpdated });
  }
  
  // Update local cache
  const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
  const index = localUsers.findIndex(u => normalizeId(u.email) === normalizeId(email));
  if (index !== -1) {
    localUsers[index] = { ...localUsers[index], name, subject, lastUpdated: teacher.lastUpdated };
    localStorage.setItem('waec_users', JSON.stringify(localUsers));
  }
  
  syncAllViews();
  document.querySelector('.gb-modal')?.remove();
  showSuccessNotification('Teacher updated successfully');
};

/**
 * Reset student password
 */
window.resetStudentPassword = async function(email) {
  const newPassword = prompt('Enter new password for student (min 6 characters):');
  
  if (!newPassword) return;
  
  if (newPassword.length < 6) {
    showErrorNotification('Password must be at least 6 characters');
    return;
  }
  
  try {
    const hash = await sha256(newPassword);
    
    // Update in Firestore
    if (typeof window.fbUpdateUser === 'function') {
      await window.fbUpdateUser(email, { hash, lastUpdated: new Date().toISOString() });
    }
    
    // Update local cache
    const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
    const index = localUsers.findIndex(u => u.email === email);
    if (index !== -1) {
      localUsers[index].hash = hash;
      localUsers[index].lastUpdated = new Date().toISOString();
      localStorage.setItem('waec_users', JSON.stringify(localUsers));
    }
    
    document.querySelector('.gb-modal')?.remove();
    alert(`✅ Password reset successfully!\n\nNew password: ${newPassword}\n\n📧 Share this with the student.`);
    
  } catch (error) {
    console.error('Error resetting password:', error);
    showErrorNotification('Failed to reset password');
  }
};

/**
 * Reset teacher password
 */
window.resetTeacherPassword = async function(email) {
  const newPassword = prompt('Enter new password for teacher (min 6 characters):');
  
  if (!newPassword) return;
  
  if (newPassword.length < 6) {
    showErrorNotification('Password must be at least 6 characters');
    return;
  }
  
  try {
    const hash = await sha256(newPassword);
    
    // Update in Firestore
    if (typeof window.fbUpdateUser === 'function') {
      await window.fbUpdateUser(email, { hash, lastUpdated: new Date().toISOString() });
    }
    
    // Update local cache
    const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
    const index = localUsers.findIndex(u => u.email === email);
    if (index !== -1) {
      localUsers[index].hash = hash;
      localUsers[index].lastUpdated = new Date().toISOString();
      localStorage.setItem('waec_users', JSON.stringify(localUsers));
    }
    
    document.querySelector('.gb-modal')?.remove();
    alert(`✅ Password reset successfully!\n\nNew password: ${newPassword}\n\n📧 Share this with the teacher.`);
    
  } catch (error) {
    console.error('Error resetting password:', error);
    showErrorNotification('Failed to reset password');
  }
};

/**
 * Delete student
 */
window.deleteStudent = async function(email) {
  if (!confirm(`Are you sure you want to delete this student account?\n\nEmail: ${email}\n\nThis action cannot be undone.`)) {
    return;
  }
  
  try {
    // Delete from Firestore
    if (typeof window.fbDeleteUser === 'function') {
      await window.fbDeleteUser(email);
    }
    
    // Delete from local cache & in-memory state
    students = students.filter(s => normalizeId(s.email) !== normalizeId(email));
    const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
    const filtered = localUsers.filter(u => normalizeId(u.email) !== normalizeId(email));
    localStorage.setItem('waec_users', JSON.stringify(filtered));
    
    syncAllViews();
    document.querySelector('.gb-modal')?.remove();
    showSuccessNotification('Student deleted successfully');
    
  } catch (error) {
    console.error('Error deleting student:', error);
    showErrorNotification('Failed to delete student');
  }
};

/**
 * Delete teacher
 */
window.deleteTeacher = async function(email) {
  if (!confirm(`Are you sure you want to delete this teacher account?\n\nEmail: ${email}\n\nThis action cannot be undone.`)) {
    return;
  }
  
  try {
    // Delete from Firestore
    if (typeof window.fbDeleteUser === 'function') {
      await window.fbDeleteUser(email);
    }
    
    // Delete from local cache & in-memory state
    teachers = teachers.filter(t => normalizeId(t.email) !== normalizeId(email));
    const localUsers = JSON.parse(localStorage.getItem('waec_users') || '[]');
    const filtered = localUsers.filter(u => normalizeId(u.email) !== normalizeId(email));
    localStorage.setItem('waec_users', JSON.stringify(filtered));
    
    syncAllViews();
    document.querySelector('.gb-modal')?.remove();
    showSuccessNotification('Teacher deleted successfully');
    
  } catch (error) {
    console.error('Error deleting teacher:', error);
    showErrorNotification('Failed to delete teacher');
  }
};

/**
 * Show success notification
 */
function showSuccessNotification(message) {
  const notification = document.createElement('div');
  notification.style.cssText = `
    position: fixed;
    top: 20px;
    right: 20px;
    background: rgba(16, 185, 129, 0.95);
    color: white;
    padding: 1rem 1.5rem;
    border-radius: 12px;
    font-weight: 700;
    font-size: 0.9rem;
    box-shadow: 0 10px 25px rgba(0,0,0,0.2);
    z-index: 10000;
    animation: slideIn 0.3s ease-out;
  `;
  notification.textContent = message;
  
  document.body.appendChild(notification);
  
  setTimeout(() => {
    notification.style.animation = 'slideOut 0.3s ease-out';
    setTimeout(() => notification.remove(), 300);
  }, 3000);
}


// =====================================================
// ANALYTICS DASHBOARD
// =====================================================

/**
 * Render analytics dashboard
 */
function renderAnalytics() {
  const grid = document.getElementById('analyticsGrid');
  if (!grid) return;
  
  if (students.length === 0 && teachers.length === 0) {
    grid.innerHTML = `
      <div class="ent-dash-analytics-placeholder">
        <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 3v18h18"/><path d="M18 17V9M13 17V5M8 17v-3"/></svg>
        <p>No data available</p>
        <span>Add students and teachers to see live analytics</span>
      </div>
    `;
    return;
  }
  
  // Calculate analytics
  const analytics = calculateInstitutionAnalytics();
  const ratio = teachers.length > 0 ? `${(students.length / teachers.length).toFixed(1)} : 1` : 'N/A';
  
  grid.innerHTML = `
    <!-- Institution Staffing & Enrollment -->
    <div class="ent-dash-report-card">
      <h3>Institution Overview</h3>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:1.25rem;margin-top:1rem;">
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Students</div>
          <div class="ent-dash-stat-value">${students.length}</div>
        </div>
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Teachers</div>
          <div class="ent-dash-stat-value">${teachers.length}</div>
        </div>
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Classes</div>
          <div class="ent-dash-stat-value">${classes.length}</div>
        </div>
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Student:Teacher</div>
          <div class="ent-dash-stat-value" style="color:#6366f1;">${ratio}</div>
        </div>
      </div>
    </div>

    <!-- Performance Overview -->
    <div class="ent-dash-report-card">
      <h3>Performance Overview</h3>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:1.25rem;margin-top:1rem;">
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Average Performance</div>
          <div class="ent-dash-stat-value" style="color:#10b981;">${analytics.avgPerformance}%</div>
        </div>
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Total Questions</div>
          <div class="ent-dash-stat-value">${analytics.totalQuestions}</div>
        </div>
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Correct Answers</div>
          <div class="ent-dash-stat-value">${analytics.totalCorrect}</div>
        </div>
        <div class="ent-dash-stat">
          <div class="ent-dash-stat-label">Active Students</div>
          <div class="ent-dash-stat-value">${analytics.activeStudents}</div>
        </div>
      </div>
    </div>
    
    <!-- Performance Distribution -->
    <div class="ent-dash-report-card">
      <h3>Performance Distribution</h3>
      <div style="margin-top:1rem;">
        ${renderPerformanceDistribution(analytics.distribution)}
      </div>
    </div>

    <!-- Class Enrollment Breakdown -->
    <div class="ent-dash-report-card">
      <h3>Class Enrollment</h3>
      <div style="margin-top:1rem;">
        ${renderClassEnrollment()}
      </div>
    </div>
    
    <!-- Top Performers -->
    <div class="ent-dash-report-card">
      <h3>Top Performers</h3>
      <div style="margin-top:1rem;">
        ${renderTopPerformers(analytics.topPerformers)}
      </div>
    </div>
    
    <!-- Students Needing Support -->
    <div class="ent-dash-report-card">
      <h3>Students Needing Support</h3>
      <div style="margin-top:1rem;">
        ${renderAtRiskStudents(analytics.atRiskStudents)}
      </div>
    </div>
    
    <!-- Activity Timeline -->
    <div class="ent-dash-report-card" style="grid-column:1/-1;">
      <h3>Recent Activity</h3>
      <div class="ent-dash-activity-list" style="margin-top:1rem;">
        ${renderActivityHtml(buildActivityItems())}
      </div>
    </div>
  `;
}

function renderClassEnrollment() {
  if (classes.length === 0) {
    return '<p style="color:var(--text-muted);text-align:center;">No classes yet</p>';
  }
  const total = students.length || 1;
  return classes.map(cls => {
    const count = cls.students || 0;
    const pct = Math.round((count / total) * 100);
    return `
      <div style="margin-bottom:0.85rem;">
        <div style="display:flex;justify-content:space-between;margin-bottom:0.35rem;">
          <span style="font-weight:600;color:var(--text-primary);">${escapeHtml(cls.name)}</span>
          <span style="font-weight:700;color:var(--text-secondary);">${count} student${count === 1 ? '' : 's'}</span>
        </div>
        <div style="height:10px;background:rgba(99,102,241,0.12);border-radius:5px;overflow:hidden;">
          <div style="width:${pct}%;height:100%;background:linear-gradient(90deg,#6366f1,#8b5cf6);"></div>
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Calculate institution analytics
 */
function calculateInstitutionAnalytics() {
  let totalQuestions = 0;
  let totalCorrect = 0;
  let activeStudents = 0;
  const performances = [];
  const topPerformers = [];
  const atRiskStudents = [];
  
  students.forEach(student => {
    const stats = getStudentStats(student.email);
    
    if (stats.answered > 0) {
      activeStudents++;
      totalQuestions += stats.answered;
      totalCorrect += stats.correct;
      
      const performance = Math.round((stats.correct / stats.answered) * 100);
      performances.push(performance);
      
      const studentData = {
        name: student.name || student.email,
        email: student.email,
        performance,
        answered: stats.answered,
        correct: stats.correct
      };
      
      if (performance >= 80) {
        topPerformers.push(studentData);
      } else if (performance < 60) {
        atRiskStudents.push(studentData);
      }
    }
  });
  
  // Sort top performers
  topPerformers.sort((a, b) => b.performance - a.performance);
  
  // Sort at-risk students
  atRiskStudents.sort((a, b) => a.performance - b.performance);
  
  // Calculate distribution
  const distribution = {
    excellent: performances.filter(p => p >= 90).length,
    good: performances.filter(p => p >= 70 && p < 90).length,
    average: performances.filter(p => p >= 50 && p < 70).length,
    poor: performances.filter(p => p < 50).length
  };
  
  const avgPerformance = performances.length > 0 
    ? Math.round(performances.reduce((sum, p) => sum + p, 0) / performances.length)
    : 0;
  
  return {
    avgPerformance,
    totalQuestions,
    totalCorrect,
    activeStudents,
    distribution,
    topPerformers: topPerformers.slice(0, 5),
    atRiskStudents: atRiskStudents.slice(0, 5)
  };
}

/**
 * Render performance distribution chart
 */
function renderPerformanceDistribution(distribution) {
  const total = Object.values(distribution).reduce((sum, count) => sum + count, 0);
  
  if (total === 0) {
    return '<p style="color:var(--text-muted);text-align:center;">No data available</p>';
  }
  
  const categories = [
    { label: 'Excellent (90-100%)', key: 'excellent', color: '#10b981' },
    { label: 'Good (70-89%)', key: 'good', color: '#3b82f6' },
    { label: 'Average (50-69%)', key: 'average', color: '#f59e0b' },
    { label: 'Needs Improvement (<50%)', key: 'poor', color: '#ef4444' }
  ];
  
  return categories.map(cat => {
    const count = distribution[cat.key];
    const percentage = Math.round((count / total) * 100);
    
    return `
      <div style="margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;margin-bottom:0.5rem;">
          <span style="font-weight:600;color:var(--text-primary);">${cat.label}</span>
          <span style="font-weight:700;color:var(--text-secondary);">${count} (${percentage}%)</span>
        </div>
        <div style="height:12px;background:rgba(0,0,0,0.1);border-radius:6px;overflow:hidden;">
          <div style="width:${percentage}%;height:100%;background:${cat.color};transition:width 0.3s;"></div>
        </div>
      </div>
    `;
  }).join('');
}

/**
 * Render top performers list
 */
function renderTopPerformers(topPerformers) {
  if (topPerformers.length === 0) {
    return '<p style="color:var(--text-muted);text-align:center;">No top performers yet</p>';
  }
  
  return `
    <div style="display:grid;gap:0.75rem;">
      ${topPerformers.map((student, index) => `
        <div style="display:flex;align-items:center;gap:1rem;padding:0.75rem;background:var(--bg-secondary);border-radius:8px;">
          <div style="width:32px;height:32px;background:linear-gradient(135deg,#10b981,#059669);border-radius:8px;display:flex;align-items:center;justify-content:center;color:white;font-weight:800;font-size:0.9rem;">
            ${index + 1}
          </div>
          <div style="flex:1;">
            <div style="font-weight:700;color:var(--text-primary);">${student.name}</div>
            <div style="font-size:0.85rem;color:var(--text-muted);">${student.answered} questions answered</div>
          </div>
          <div style="font-size:1.25rem;font-weight:800;color:#10b981;">${student.performance}%</div>
        </div>
      `).join('')}
    </div>
  `;
}

/**
 * Render at-risk students list
 */
function renderAtRiskStudents(atRiskStudents) {
  if (atRiskStudents.length === 0) {
    return '<p style="color:var(--text-muted);text-align:center;">All students performing well! 🎉</p>';
  }
  
  return `
    <div style="display:grid;gap:0.75rem;">
      ${atRiskStudents.map(student => `
        <div style="display:flex;align-items:center;gap:1rem;padding:0.75rem;background:rgba(239,68,68,0.05);border:1px solid rgba(239,68,68,0.2);border-radius:8px;">
          <div style="width:32px;height:32px;background:linear-gradient(135deg,#ef4444,#dc2626);border-radius:8px;display:flex;align-items:center;justify-content:center;color:white;font-weight:800;font-size:0.9rem;">
            ⚠
          </div>
          <div style="flex:1;">
            <div style="font-weight:700;color:var(--text-primary);">${student.name}</div>
            <div style="font-size:0.85rem;color:var(--text-muted);">${student.answered} questions answered</div>
          </div>
          <div style="font-size:1.25rem;font-weight:800;color:#ef4444;">${student.performance}%</div>
        </div>
      `).join('')}
    </div>
  `;
}



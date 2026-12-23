import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  getDocs,
  collection,
  updateDoc,
  deleteDoc,
  query,
  orderBy,
  addDoc
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { 
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithCredential,
  GoogleAuthProvider
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { 
  getStorage, 
  ref, 
  uploadBytesResumable, 
  getDownloadURL 
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-storage.js";

const firebaseConfig = {
  apiKey: "AIzaSyA2EiDZcp3h5l7zZ4Cbc48RwrSr8ARq9GM",
  authDomain: "vision-education-main.firebaseapp.com",
  projectId: "vision-education-main",
  storageBucket: "vision-education-main.firebasestorage.app",
  messagingSenderId: "1085532052475",
  appId: "1:1085532052475:web:8ea9dd1f0b28f81868895e",
  measurementId: "G-Q6SPHR6E2N"
};

// Initialize Firebase
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const storage = getStorage(app);

window.fbAuth = auth;
window.fbStorage = storage;

function resolveEmailKey(email) {
  const raw = (email || "").toString().trim();
  const lower = raw.toLowerCase();
  const authEmail = auth?.currentUser?.email || "";
  if (authEmail && authEmail.toLowerCase() === lower) return authEmail;
  return lower;
}

function candidateEmailKeys(email) {
  const raw = (email || "").toString().trim();
  const lower = raw.toLowerCase();
  const authEmail = auth?.currentUser?.email || "";
  const keys = [];
  if (authEmail && authEmail.toLowerCase() === lower) keys.push(authEmail);
  if (raw) keys.push(raw);
  if (lower) keys.push(lower);
  return [...new Set(keys.filter(Boolean))];
}

/**
 * Helper to wait for Firebase Auth to initialize if it's currently null
 * Uses a shared promise to prevent multiple simultaneous waits
 */
let authWaitPromise = null;
async function waitForAuth(timeoutMs = 3000) {
  // If already authenticated, return immediately
  if (auth.currentUser) return auth.currentUser;
  
  // If already waiting, return the existing promise
  if (authWaitPromise) return authWaitPromise;
  
  // Create new wait promise
  authWaitPromise = new Promise((resolve) => {
    const start = Date.now();
    let resolved = false;
    
    const unsubscribe = auth.onAuthStateChanged((user) => {
      if (resolved) return;
      
      if (user) {
        resolved = true;
        unsubscribe();
        authWaitPromise = null;
        resolve(user);
      } else if (Date.now() - start > timeoutMs) {
        resolved = true;
        unsubscribe();
        authWaitPromise = null;
        resolve(null);
      }
    });
    
    // Safety timeout
    setTimeout(() => {
      if (resolved) return;
      resolved = true;
      unsubscribe();
      authWaitPromise = null;
      resolve(auth.currentUser);
    }, timeoutMs);
  });
  
  return authWaitPromise;
}

// Export waitForAuth as window function for use in other scripts
window.waitForAuth = waitForAuth;
export { waitForAuth };

/* ─────────────────────────────────────────────────────────────
   USER DATABASE  (Firestore collection: "users")
   Document ID = lowercased email address
   ───────────────────────────────────────────────────────────── */

/**
 * Fetch a single user by email from Firestore.
 * @param {string} email
 * @param {string} [collectionName='users'] - Override collection (e.g. 'parent_users')
 * Returns the user object or null if not found.
 */
window.fbGetUser = async function(email, collectionName = 'users') {
  if (!email) return null;
  
  // Quick check: if no auth user, don't try to read from Firestore
  if (!auth.currentUser) {
    return null;
  }
  
  try {
    const keys = candidateEmailKeys(email);
    
    for (const key of keys) {
      const docSnap = await getDoc(doc(db, collectionName, key));
      if (docSnap.exists()) return docSnap.data();
    }
    return null;
  } catch(err) {
    if (!err.message?.includes('permission') && !err.message?.includes('Missing or insufficient permissions')) {
      console.warn(`[Firebase] fbGetUser(${collectionName}) failed:`, err.message);
    }
    return null;
  }
};
export const fbGetUser = window.fbGetUser;

/**
 * Save (upsert) a user to Firestore.
 * @param {object} user
 * @param {string} [collectionName='users']
 */
window.fbSaveUser = async function(user, collectionName = 'users') {
  if (!user || !user.email) return;
  
  // Quick check: if no auth user, don't even try to wait
  if (!auth.currentUser) {
    // Silently skip - this is expected when Firebase Auth isn't set up
    return;
  }
  
  try {
    const key = resolveEmailKey(user.email);
    const payload = { ...user, email: key, emailLower: user.email.toLowerCase(), lastUpdated: new Date().toISOString() };
    await setDoc(doc(db, collectionName, key), payload, { merge: true });
    console.log(`[Firebase] User saved to ${collectionName}: ${key}`);
  } catch(err) {
    // Silently suppress permission errors - expected when not authenticated
    if (!err.message?.includes('permission') && !err.message?.includes('Missing or insufficient permissions')) {
      console.warn(`[Firebase] fbSaveUser(${collectionName}) failed:`, err.message);
    }
  }
};
export const fbSaveUser = window.fbSaveUser;

/**
 * Update specific fields on a user document.
 * @param {string} email
 * @param {object} fields
 * @param {string} [collectionName='users']
 */
window.fbUpdateUser = async function(email, fields, collectionName = 'users') {
  if (!email || !fields) return { success: false, error: "Missing email or fields" };
  try {
    const key = resolveEmailKey(email);
    const ref = doc(db, collectionName, key);
    const snap = await getDoc(ref);
    const next = { ...fields, emailLower: email.toLowerCase(), lastUpdated: new Date().toISOString() };
    if (snap.exists()) await updateDoc(ref, next);
    else await setDoc(ref, { email: key, ...next }, { merge: true });
    return { success: true };
  } catch(e) {
    console.warn(`[Firebase] fbUpdateUser(${collectionName}) failed:`, e.message);
    return { success: false, error: e.message };
  }
};
export const fbUpdateUser = window.fbUpdateUser;

/**
 * Sign up a new user to Firebase Auth.
 */
window.fbCreateUserWithoutSignIn = async function(email, password) {
  try {
    const appName = 'secondary-user-creator';
    const { getApps } = await import("https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js");
    const { signOut: secondarySignOut } = await import("https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js");
    const existing = getApps().find(a => a.name === appName);
    const secondaryApp = existing || initializeApp(firebaseConfig, appName);
    const secondaryAuth = getAuth(secondaryApp);
    const userCredential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
    const uid = userCredential.user?.uid || null;
    await secondarySignOut(secondaryAuth).catch(() => {});
    console.log("[Firebase] Created user without switching session:", email);
    return { success: true, uid, email };
  } catch (error) {
    console.warn("[Firebase] Secondary user creation failed:", error.message);
    return { success: false, error: error.message, code: error.code };
  }
};
export const fbCreateUserWithoutSignIn = window.fbCreateUserWithoutSignIn;

window.fbSignUp = async function(email, password) {
  try {
    const userCredential = await createUserWithEmailAndPassword(auth, email, password);
    console.log("[Firebase] Signed up as:", userCredential.user.email);
    return { success: true, user: userCredential.user };
  } catch (error) {
    if (error.code === 'auth/email-already-in-use') {
      console.log("[Firebase] Account exists in Auth, falling back to Sign-In...");
      return await window.fbSignIn(email, password);
    }
    console.warn("[Firebase] Auth Sign-Up failed:", error.message);
    return { success: false, error: error.message };
  }
};
export const fbSignUp = window.fbSignUp;

/**
 * Sign in to Firebase Auth.
 */
window.fbSignIn = async function(email, password) {
  try {
    const userCredential = await signInWithEmailAndPassword(auth, email, password);
    console.log("[Firebase] Signed in as:", userCredential.user.email);
    return { success: true, user: userCredential.user };
  } catch (error) {
    if (error.code === 'auth/user-not-found') {
      console.log("[Firebase] Admin logic: Creating missing Auth record...");
      try {
        const newCredential = await createUserWithEmailAndPassword(auth, email, password);
        return { success: true, user: newCredential.user };
      } catch (createErr) {
        console.warn("[Firebase] Auth creation failed:", createErr.message);
        return { success: false, error: createErr.message };
      }
    }
    console.warn("[Firebase] Auth Sign-In failed:", error.message);
    return { success: false, error: error.message };
  }
};
export const fbSignIn = window.fbSignIn;

/**
 * Sign in to Firebase Auth using a Google ID Token (from GIS)
 * @param {string} idToken 
 */
window.fbSignInWithGoogle = async function(idToken) {
  try {
    const credential = GoogleAuthProvider.credential(idToken);
    const result = await signInWithCredential(auth, credential);
    console.log("[Firebase] Google Auth successful:", result.user.email);
    return { success: true, user: result.user };
  } catch (error) {
    console.warn("[Firebase] Google Auth failed:", error.message);
    return { success: false, error: error.message };
  }
};
export const fbSignInWithGoogle = window.fbSignInWithGoogle;

/**
 * Toggle WhatsApp Opt-in for a user.
 * @param {string} email 
 * @param {boolean} status 
 */
window.fbSetWAOptIn = async function(email, status) {
  return await window.fbUpdateUser(email, { waOptIn: status });
};
export const fbSetWAOptIn = window.fbSetWAOptIn;



/**
 * Get all users from a specific Firestore collection (admin only).
 * @param {string} [collectionName='users']
 * @returns {Promise<Array>}
 */
window.fbGetAllUsers = async function(collectionName = "users") {
  try {
    const snapshot = await getDocs(collection(db, collectionName));
    const users = [];
    snapshot.forEach(d => users.push(d.data()));
    return users;
  } catch(err) {
    console.warn(`[Firebase] fbGetAllUsers(${collectionName}) failed:`, err.message);
    return [];
  }
};
export const fbGetAllUsers = window.fbGetAllUsers;

/**
 * Delete a user document from Firestore permanently.
 * @param {string} email
 * @param {string} [collectionName='users']
 */
window.fbDeleteUser = async function(email, collectionName = 'users') {
  if (!email) return { success: false, error: "Email required" };
  try {
    const key = email.toLowerCase();
    await deleteDoc(doc(db, collectionName, key));
    console.log(`[Firebase] User ${key} deleted from ${collectionName}`);
    return { success: true };
  } catch(err) {
    console.warn(`[Firebase] fbDeleteUser(${collectionName}) failed:`, err.message);
    return { success: false, error: err.message };
  }
};
export const fbDeleteUser = window.fbDeleteUser;

/**
 * Seeds the 4 hardcoded system accounts into Firestore if they don't exist.
 * Called once on auth.js DOMContentLoaded.
 * CRITICAL FIX: Only seed when Firebase Auth user is signed in to prevent permission errors.
 */
window.adminInitFirebase = async function(accounts) {
  if (!accounts || !accounts.length) return;
  
  // CRITICAL: Only seed Firestore when a Firebase Auth user is signed in.
  // Without this, every page load triggers "Missing or insufficient permissions" errors.
  const currentUser = auth?.currentUser;
  if (!currentUser) {
    // No Firebase Auth session — skip Firestore seeding, local cache is already updated.
    return;
  }
  
  // Additional safety: Wait a bit to ensure Firestore rules have processed the auth state
  await new Promise(resolve => setTimeout(resolve, 1000));
  
  for (const account of accounts) {
    try {
      const key = account.email.toLowerCase();
      const existing = await getDoc(doc(db, "users", key));
      if (!existing.exists()) {
        // New account — create it
        await setDoc(doc(db, "users", key), {
          ...account,
          email: key,
          createdAt: Date.now(),
          lastUpdated: new Date().toISOString()
        });
        console.log(`[Firebase] Seeded system account: ${key}`);
      } else {
        // Existing — update role/hash but preserve other fields
        const data = existing.data();
        await setDoc(doc(db, "users", key), {
          ...data,
          role: account.role,
          hash: account.hash,
          ...(account.schoolName ? { schoolName: account.schoolName } : {}),
          ...(account.schoolCode ? { schoolCode: account.schoolCode } : {}),
          ...(account.institutionId ? { institutionId: account.institutionId } : {}),
          ...(account.subscriptionExpiry ? { subscriptionExpiry: account.subscriptionExpiry } : {}),
          lastUpdated: new Date().toISOString()
        });
      }
    } catch(err) {
      // Silently suppress permission errors — they're expected when Firebase Auth session isn't set up yet
      if (!err.message?.includes('permission') && !err.message?.includes('Missing or insufficient permissions')) {
        console.warn(`[Firebase] adminInitFirebase failed for ${account.email}:`, err.message);
      }
    }
  }
};

/* ─────────────────────────────────────────────────────────────
   TOPIC MASTERY  (stored inside student_stats doc)
   ───────────────────────────────────────────────────────────── */

/**
 * Save per-topic mastery score to Firestore.
 * topicScores = { "Core Mathematics": { correct: 12, total: 20 }, ... }
 */
window.fbSaveTopicMastery = async function(email, topicScores) {
  if (!email || !topicScores) return;
  try {
    await setDoc(doc(db, "student_stats", email.toLowerCase()), {
      topicMastery: topicScores,
      lastUpdated: new Date().toISOString()
    }, { merge: true });
    console.log('[Firebase] Topic mastery saved for', email);
  } catch(err) {
    console.warn('[Firebase] fbSaveTopicMastery failed:', err.message);
  }
};

/**
 * Get topic mastery for a student.
 * Returns { "Core Mathematics": { correct: 12, total: 20, pct: 60 }, ... }
 */
window.fbGetTopicMastery = async function(email) {
  if (!email) return {};
  try {
    const snap = await getDoc(doc(db, "student_stats", email.toLowerCase()));
    if (snap.exists()) return snap.data().topicMastery || {};
    return {};
  } catch(err) {
    console.warn('[Firebase] fbGetTopicMastery failed:', err.message);
    return {};
  }
};
export const fbGetTopicMastery = window.fbGetTopicMastery;

/**
 * Get top N students sorted by score for the leaderboard.
 * Returns array of { name, email, score, accuracy, school }
 */
window.fbGetLeaderboard = async function(limit = 50) {
  try {
    const snapshot = await getDocs(collection(db, "student_stats"));
    const entries = [];
    snapshot.forEach(d => {
      const data = d.data();
      if (data.stats && data.stats.answered > 0) {
        const accuracy = Math.round((data.stats.correct / data.stats.answered) * 100);
        entries.push({
          email: d.id,
          name: data.name || d.id.split('@')[0],
          school: data.school || 'Vision Academy',
          score: (data.stats.correct * 10) + data.stats.answered,
          accuracy,
          correct: data.stats.correct,
          answered: data.stats.answered,
          streak: data.streak?.currentStreak || 0
        });
      }
    });
    return entries.sort((a, b) => b.score - a.score).slice(0, limit);
  } catch(err) {
    console.warn('[Firebase] fbGetLeaderboard failed:', err.message);
    return [];
  }
};

/* ─────────────────────────────────────────────────────────────
   STUDY PLANNER  (Firestore collection: "student_plans")
   ───────────────────────────────────────────────────────────── */

/**
 * Save AI-generated study plan to Firestore.
 */
window.fbSavePlan = async function(email, plan) {
  if (!email || !plan) return;
  try {
    await setDoc(doc(db, "student_plans", email.toLowerCase()), {
      plan,
      timestamp: Date.now(),
      generatedAt: new Date().toISOString()
    });
    console.log('[Firebase] Study plan saved for', email);
  } catch(err) {
    console.warn('[Firebase] fbSavePlan failed:', err.message);
  }
};

/**
 * Load AI-generated study plan from Firestore.
 * Returns { plan, timestamp } or null.
 */
window.fbGetPlan = async function(email) {
  if (!email) return null;
  try {
    const snap = await getDoc(doc(db, "student_plans", email.toLowerCase()));
    if (snap.exists()) return snap.data();
    return null;
  } catch(err) {
    console.warn('[Firebase] fbGetPlan failed:', err.message);
    return null;
  }
};

/* ─────────────────────────────────────────────────────────────
   STUDENT STATS  (Firestore collection: "student_stats")
   ───────────────────────────────────────────────────────────── */

/**
 * Syncs student's local localStorage data to Firebase
 */
window.syncStateToCloud = async function(email) {
  if (!email) return;
  
  // Quick check: if no auth user, don't try to sync
  if (!auth.currentUser) {
    return;
  }

  try {
    const statsKey = 'waec_stats_' + email;
    const streakKey = 'vision_streak_' + email;
    const mockKey = 'vision_last_mock_result';

    let stats = { answered: 0, correct: 0 };
    try { stats = JSON.parse(localStorage.getItem(statsKey)) || stats; } catch(e) {}

    let streak = { currentStreak: 0 };
    try { streak = JSON.parse(localStorage.getItem(streakKey)) || streak; } catch(e) {}

    let lastMock = null;
    try { lastMock = JSON.parse(localStorage.getItem(mockKey)); } catch(e) {}
    if (lastMock && lastMock.email !== email) lastMock = null;

    const payload = {
      stats,
      streak,
      lastMock,
      lastUpdated: new Date().toISOString()
    };

    await setDoc(doc(db, "student_stats", email.toLowerCase()), payload, { merge: true });
    console.log(`[Firebase] Stats synced for ${email}`);
  } catch(error) {
    // Silently fail if permissions are missing - this is expected on public pages or before auth
    if (error.code === 'permission-denied' || 
        error.message?.includes('permission') || 
        error.message?.includes('Missing or insufficient permissions')) {
      console.log(`[Firebase] Sync skipped - authentication required`);
      return;
    }
    console.error(`[Firebase] syncStateToCloud failed:`, error);
  }
};

/**
 * Retrieves the latest stats for a specific student from Firebase
 */
window.pullStateFromCloud = async function(email) {
  if (!email) return null;
  try {
    const docSnap = await getDoc(doc(db, "student_stats", email.toLowerCase()));
    if (docSnap.exists()) return docSnap.data();
    return null;
  } catch(error) {
    console.error(`[Firebase] pullStateFromCloud failed:`, error);
    return null;
  }
};
export const pullStateFromCloud = window.pullStateFromCloud;

/* ─────────────────────────────────────────────────────────────
   PARENT LINKING  (Firestore collection: "student_links")
   ───────────────────────────────────────────────────────────── */

/**
 * Generates a 6-digit secure linking code for a student
 */
window.generateLinkingCode = async function(email, childName, childSchool) {
  if (!email) return null;
  try {
    const code = Math.floor(100000 + Math.random() * 900000).toString();
    const payload = {
      codeExpires: Date.now() + 15 * 60 * 1000, // 15 mins
      email: email.toLowerCase(),
      childEmail: email.toLowerCase(),
      childName: childName || email.split('@')[0],
      childSchool: childSchool || ''
    };
    await setDoc(doc(db, "student_links", code), payload);
    return code;
  } catch(error) {
    console.error("[Firebase] generateLinkingCode failed:", error);
    return null;
  }
};

/**
 * Verifies a 6-digit secure linking code and returns the full link payload
 * (childEmail, childName, childSchool, expiresAt)
 */
window.verifyLinkingCode = async function(code) {
  if (!code) return null;
  try {
    const docSnap = await getDoc(doc(db, "student_links", code));
    if (docSnap.exists()) {
      const data = docSnap.data();
      if (Date.now() > data.codeExpires) return null; // Expired
      return data.email;
    }
    return null;
  } catch(error) {
    console.error("[Firebase] verifyLinkingCode failed:", error);
    return null;
  }
};

/**
 * Get full link code payload for parent portal linking.
 * Returns { childEmail, childName, childSchool, codeExpires } or null.
 */
const _fbGetLinkCode = async function(code) {
  if (!code) return null;
  try {
    const docSnap = await getDoc(doc(db, "student_links", code));
    if (docSnap.exists()) {
      const data = docSnap.data();
      if (Date.now() > (data.codeExpires || 0)) return null;
      return {
        childEmail: data.email || data.childEmail,
        childName: data.childName || null,
        childSchool: data.childSchool || null,
        codeExpires: data.codeExpires
      };
    }
    return null;
  } catch(error) {
    console.error("[Firebase] fbGetLinkCode failed:", error);
    return null;
  }
};
window.fbGetLinkCode = _fbGetLinkCode;
export const fbGetLinkCode = _fbGetLinkCode;

/* ─────────────────────────────────────────────────────────────
   LEARNING MATERIALS  (Firestore collection: "learning_materials")
   ───────────────────────────────────────────────────────────── */

/**
 * Save or update a material in Firestore.
 */
window.fbSaveMaterial = async function(mat) {
  if (!mat || !mat.id) return;
  
  // Check if user is authenticated
  if (!auth.currentUser) {
    console.warn('[Firebase] Cannot save material - user not authenticated');
    console.warn('[Firebase] Admin must be signed into Firebase Auth');
    return;
  }
  
  try {
    await setDoc(doc(db, "learning_materials", mat.id), mat, { merge: true });
    console.log('[Firebase] ✅ Material saved to Firestore:', mat.title);
  } catch(err) {
    console.error('[Firebase] ❌ fbSaveMaterial failed:', err.message);
    console.error('[Firebase] Material data:', mat);
  }
};

/**
 * Get all learning materials from Firestore.
 */
window.fbGetMaterials = async function() {
  try {
    const snapshot = await getDocs(collection(db, "learning_materials"));
    const mats = [];
    snapshot.forEach(d => mats.push(d.data()));
    return mats;
  } catch(err) {
    console.error('[Firebase] fbGetMaterials failed:', err.message);
    return [];
  }
};

/**
 * Sync materials from Firestore to localStorage for offline access.
 * This function is called on dashboard load to ensure students see the latest materials.
 */
window.syncMaterials = async function() {
  try {
    console.log('[Firebase] Syncing materials from Firestore...');
    const cloudMaterials = await window.fbGetMaterials();
    
    if (cloudMaterials && cloudMaterials.length > 0) {
      // Save to localStorage
      localStorage.setItem('vision_materials', JSON.stringify(cloudMaterials));
      console.log(`[Firebase] ✅ Synced ${cloudMaterials.length} materials to localStorage`);
      return cloudMaterials;
    } else {
      console.log('[Firebase] No materials found in Firestore');
      return [];
    }
  } catch(err) {
    console.error('[Firebase] syncMaterials failed:', err.message);
    // Return cached materials if sync fails
    try {
      const cached = localStorage.getItem('vision_materials');
      return cached ? JSON.parse(cached) : [];
    } catch(e) {
      return [];
    }
  }
};
export const syncMaterials = window.syncMaterials;

/**
 * Get materials from localStorage cache (populated by syncMaterials).
 * This is a synchronous function for use in dashboard rendering.
 */
window.getMaterials = function() {
  try {
    const cached = localStorage.getItem('vision_materials');
    const materials = cached ? JSON.parse(cached) : [];
    console.log(`[Materials] Loaded ${materials.length} materials from cache`);
    return materials;
  } catch(e) {
    console.error('[Materials] Failed to load from cache:', e.message);
    return [];
  }
};
export const getMaterials = window.getMaterials;

/**
 * Debug function to test materials sync
 */
window.testMaterialsSync = async function() {
  console.log('=== MATERIALS SYNC TEST ===');
  
  // Test 1: Check if functions exist
  console.log('1. Function availability:');
  console.log('   - fbGetMaterials:', typeof window.fbGetMaterials);
  console.log('   - syncMaterials:', typeof window.syncMaterials);
  console.log('   - getMaterials:', typeof window.getMaterials);
  
  // Test 2: Check Firestore
  console.log('\n2. Fetching from Firestore...');
  try {
    const cloudMaterials = await window.fbGetMaterials();
    console.log(`   ✅ Found ${cloudMaterials.length} materials in Firestore`);
    if (cloudMaterials.length > 0) {
      console.log('   First material:', cloudMaterials[0]);
    }
  } catch(err) {
    console.error('   ❌ Firestore fetch failed:', err.message);
  }
  
  // Test 3: Check localStorage
  console.log('\n3. Checking localStorage...');
  const cached = localStorage.getItem('vision_materials');
  if (cached) {
    const materials = JSON.parse(cached);
    console.log(`   ✅ Found ${materials.length} materials in cache`);
    if (materials.length > 0) {
      console.log('   First material:', materials[0]);
    }
  } else {
    console.log('   ❌ No materials in cache');
  }
  
  // Test 4: Sync
  console.log('\n4. Running sync...');
  try {
    const synced = await window.syncMaterials();
    console.log(`   ✅ Synced ${synced.length} materials`);
  } catch(err) {
    console.error('   ❌ Sync failed:', err.message);
  }
  
  // Test 5: Get materials
  console.log('\n5. Getting materials...');
  const materials = window.getMaterials();
  console.log(`   ✅ getMaterials() returned ${materials.length} materials`);
  
  console.log('\n=== TEST COMPLETE ===');
  return materials;
};

/**
 * Delete a material from Firestore and R2.
 */
window.fbDeleteMaterial = async function(id) {
  if (!id) return;
  
  // Check if user is authenticated
  if (!auth.currentUser) {
    console.warn('[Firebase] Cannot delete material - user not authenticated');
    console.warn('[Firebase] Admin must be signed into Firebase Auth');
    return;
  }
  
  try {
    const response = await fetch(`/api/upload?materialId=${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({ error: 'Unknown error' }));
      throw new Error(error.error || 'Cloud storage deletion failed');
    }
    console.log('[Firebase] ✅ Material deleted (R2 + Firestore):', id);
  } catch(err) {
    console.error('[Firebase] ❌ fbDeleteMaterial failed:', err.message);
  }
};

/* ─────────────────────────────────────────────────────────────
   BROADCASTS  (Firestore collection: "broadcasts")
   ───────────────────────────────────────────────────────────── */

/**
 * Save a new broadcast announcement to Firestore.
 */
window.fbSaveBroadcast = async function(broadcast) {
  if (!broadcast || !broadcast.id) return;
  try {
    await waitForAuth();
    if (!auth.currentUser) {
      console.warn('[Firebase] Cannot save broadcast - user not authenticated');
      return;
    }
    await setDoc(doc(db, "broadcasts", broadcast.id), broadcast);
    console.log('[Firebase] Broadcast saved:', broadcast.title);
  } catch(err) {
    if (!err.message?.includes('permission') && !err.message?.includes('Missing or insufficient permissions')) {
      console.error('[Firebase] fbSaveBroadcast failed:', err.message);
    }
  }
};

/**
 * Get the latest broadcasts from Firestore.
 */
window.fbGetBroadcasts = async function() {
  // Quick check: if no auth user, don't try to read from Firestore
  if (!auth.currentUser) {
    return [];
  }
  
  try {
    const snapshot = await getDocs(collection(db, "broadcasts"));
    const list = [];
    snapshot.forEach(d => list.push(d.data()));
    // Sort by date descending
    return list.sort((a, b) => new Date(b.date) - new Date(a.date));
  } catch(err) {
    // Silently fail if permissions are missing - this is expected on public pages
    if (!err.message?.includes('permission') && !err.message?.includes('Missing or insufficient permissions')) {
      console.error('[Firebase] fbGetBroadcasts failed:', err.message);
    }
    return [];
  }
};

/**
 * Delete a broadcast from Firestore.
 */
window.fbDeleteBroadcast = async function(id) {
  if (!id) return;
  try {
    await waitForAuth();
    if (!auth.currentUser) {
      console.warn('[Firebase] Cannot delete broadcast - user not authenticated');
      return;
    }
    await deleteDoc(doc(db, "broadcasts", id));
    console.log('[Firebase] Broadcast deleted:', id);
  } catch(err) {
    if (!err.message?.includes('permission') && !err.message?.includes('Missing or insufficient permissions')) {
      console.error('[Firebase] fbDeleteBroadcast failed:', err.message);
    }
  }
};

/* ─────────────────────────────────────────────────────────────
   STORAGE UPLOADS
   ───────────────────────────────────────────────────────────── */
const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB

/**
 * Upload a file to Firebase Storage.
 * @param {File} file - The file object to upload
 * @param {string} path - The storage path (e.g. 'materials/physics.pdf')
 * @param {Function} onProgress - Progress callback (percentage)
 * @returns {Promise<string>} - Download URL
 */
window.fbUploadData = async function(file, path, onProgress) {
  if (!file) throw new Error("No file selected.");
  if (file.size > MAX_FILE_SIZE) throw new Error("File exceeds 50MB limit.");

  // Initialization check
  if (!storage) {
    console.error("[Firebase] Storage not initialized. Initializing now...");
    try {
        const currentApp = initializeApp(firebaseConfig);
        storage = getStorage(currentApp);
    } catch(e) {
        throw new Error("Could not initialize Cloud Storage module.");
    }
  }

  const storageRef = ref(storage, path);
  console.log("[Storage] Starting upload to:", path);
  
  const uploadTask = uploadBytesResumable(storageRef, file);

  return new Promise((resolve, reject) => {
    uploadTask.on('state_changed', 
      (snapshot) => {
        const progress = (snapshot.bytesTransferred / snapshot.totalBytes) * 100;
        if (onProgress) onProgress(progress);
      }, 
      (error) => {
        let msg = "Upload failed: " + error.code;
        if (error.code === 'storage/unauthorized') {
            msg = "Security Error: Please update your Firebase Storage Rules to allow uploads.";
        } else if (error.code === 'storage/quota-exceeded') {
            msg = "Quota Error: Firebase storage limit reached.";
        }
        console.error("[Storage] Error:", error);
        reject(new Error(msg));
      }, 
      () => {
        getDownloadURL(uploadTask.snapshot.ref)
            .then(url => {
                console.log("[Storage] Upload complete. URL:", url);
                resolve(url);
            })
            .catch(reject);
      }
    );
  });
};


/* ─────────────────────────────────────────────────────────────
   CERTIFICATES  (Firestore collection: "certificates")
   Also stored as an array in student_stats for per-user access
   ───────────────────────────────────────────────────────────── */

/**
 * Save a certificate to the dedicated 'certificates' Firestore collection.
 * Document ID = certId (e.g. "VE-AB3K7WX2")
 * @param {object} certData - Full certificate payload
 */
window.fbSaveCertificate = async function(certData) {
  if (!certData || !certData.certId) return;
  try {
    await setDoc(doc(db, "certificates", certData.certId), {
      ...certData,
      emailLower: (certData.email || '').toLowerCase(),
      savedAt: new Date().toISOString()
    });
    console.log('[Firebase] Certificate saved:', certData.certId);
  } catch(err) {
    console.warn('[Firebase] fbSaveCertificate failed:', err.message);
  }
};

/**
 * Look up a certificate by its ID (for verification/sharing).
 * @param {string} certId
 * @returns {object|null}
 */
window.fbGetCertificate = async function(certId) {
  if (!certId) return null;
  try {
    const snap = await getDoc(doc(db, "certificates", certId));
    if (snap.exists()) return snap.data();
    return null;
  } catch(err) {
    console.warn('[Firebase] fbGetCertificate failed:', err.message);
    return null;
  }
};

/**
 * Append a certificate summary to the user's student_stats document.
 * This allows the dashboard to quickly list all certificates without
 * querying the entire certificates collection.
 * @param {string} email
 * @param {object} certData
 */
window.fbAppendCertificateToUser = async function(email, certData) {
  if (!email || !certData) return;
  try {
    const key = email.toLowerCase();
    const statsRef = doc(db, "student_stats", key);
    const snap = await getDoc(statsRef);
    
    const certSummary = {
      certId: certData.certId,
      subject: certData.subject,
      score: certData.score,
      grade: certData.grade,
      mockTitle: certData.mockTitle,
      date: certData.date,
      issuedAt: certData.issuedAt || new Date().toISOString()
    };

    let certificates = [];
    if (snap.exists() && snap.data().certificates) {
      certificates = snap.data().certificates;
      // Avoid duplicates (same certId)
      if (certificates.some(c => c.certId === certData.certId)) {
        console.log('[Firebase] Certificate already exists for user, skipping.');
        return;
      }
    }
    certificates.unshift(certSummary);
    // Keep last 50 certificates
    if (certificates.length > 50) certificates = certificates.slice(0, 50);

    await setDoc(statsRef, { certificates, lastUpdated: new Date().toISOString() }, { merge: true });
    console.log('[Firebase] Certificate appended to user stats:', certData.certId);
  } catch(err) {
    console.warn('[Firebase] fbAppendCertificateToUser failed:', err.message);
  }
};

/**
 * Get all certificates for a user from their student_stats doc.
 * @param {string} email
 * @returns {Array} - Array of certificate summary objects
 */
window.fbGetUserCertificates = async function(email) {
  if (!email) return [];
  try {
    const snap = await getDoc(doc(db, "student_stats", email.toLowerCase()));
    if (snap.exists() && snap.data().certificates) {
      return snap.data().certificates;
    }
    return [];
  } catch(err) {
    console.warn('[Firebase] fbGetUserCertificates failed:', err.message);
    return [];
  }
};

/**
 * SUPPORT CHATS (Firestore collection: "support_chats")
 */

window.fbGetSupportChats = async function() {
  try {
    const q = query(collection(db, "support_chats"));
    const snap = await getDocs(q);
    const chats = [];
    snap.forEach(doc => chats.push({ id: doc.id, ...doc.data() }));
    // Sort manually in case indices aren't ready
    return chats.sort((a, b) => new Date(b.lastUpdated) - new Date(a.lastUpdated));
  } catch(err) {
    console.error('[Firebase] fbGetSupportChats failed:', err.message);
    return [];
  }
};

window.fbGetChatMessages = async function(phone) {
  if (!phone) return [];
  try {
    const q = query(collection(db, "support_chats", phone, "messages"), orderBy("timestamp", "asc"));
    const snap = await getDocs(q);
    const messages = [];
    snap.forEach(doc => messages.push({ id: doc.id, ...doc.data() }));
    return messages;
  } catch(err) {
    console.error('[Firebase] fbGetChatMessages failed:', err.message);
    return [];
  }
};

window.fbSaveChatMessage = async function(phone, msgData) {
  if (!phone || !msgData) return;
  try {
    // 1. Add to messages sub-collection
    await addDoc(collection(db, "support_chats", phone, "messages"), msgData);
    
    // 2. Update main chat doc for sorting
    await setDoc(doc(db, "support_chats", phone), {
      lastMessage: msgData.text,
      lastUpdated: new Date().toISOString()
    }, { merge: true });
    
    console.log('[Firebase] Chat message saved');
  } catch(err) {
    console.error('[Firebase] fbSaveChatMessage failed:', err.message);
  }
};


/* ─────────────────────────────────────────────────────────────
   AUTO-SYNC on import (non-parent pages)
   CRITICAL FIX: Only sync when Firebase Auth is ready and user is authenticated
   ───────────────────────────────────────────────────────────── */
if (typeof window !== 'undefined' && window.location.pathname !== '/parent-portal') {
  // Wait for Firebase Auth to initialize before attempting sync
  setTimeout(async () => {
    try {
      // Wait for auth to be ready
      await waitForAuth(5000);
      
      // Only proceed if we have an authenticated Firebase user
      if (!auth.currentUser) {
        return; // Silently skip sync if not authenticated
      }
      
      const sessionString = sessionStorage.getItem('waec_session') || localStorage.getItem('waec_session');
      if (sessionString) {
        const session = JSON.parse(sessionString);
        if (session && session.email && session.role !== 'parent') {
          // Verify the session email matches the authenticated user
          if (auth.currentUser.email.toLowerCase() === session.email.toLowerCase()) {
            window.syncStateToCloud(session.email);
            // Also sync materials for student dashboard
            if (typeof window.syncMaterials === 'function') window.syncMaterials();
          }
        }
      }
    } catch(e) {
      // Silently fail - this is expected on public pages
    }
  }, 3000); // Increased delay to ensure Firebase Auth is fully initialized
}






// ============================================
// QUIZ MANAGEMENT FUNCTIONS
// ============================================

/**
 * Save quizzes for a teacher
 */
window.fbSaveQuizzes = async function(teacherEmail, quizzes) {
  try {
    const email = resolveEmailKey(teacherEmail);
    const quizzesRef = doc(db, "quizzes", email);
    
    await setDoc(quizzesRef, {
      teacherEmail: email,
      quizzes: quizzes,
      lastUpdated: new Date().toISOString()
    }, { merge: true });
    
    console.log("[Firebase] ✅ Quizzes saved for:", email);
    return { success: true };
  } catch (error) {
    console.error("[Firebase] Error saving quizzes:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Get quizzes for a teacher
 */
window.fbGetQuizzes = async function(teacherEmail, institutionId = null) {
  try {
    const email = resolveEmailKey(teacherEmail);
    const quizzesRef = doc(db, "quizzes", email);
    const quizzesSnap = await getDoc(quizzesRef);
    
    if (quizzesSnap.exists()) {
      const data = quizzesSnap.data();
      let quizzes = data.quizzes || [];
      
      // Filter by institution if provided
      if (institutionId) {
        quizzes = quizzes.filter(q => q.institutionId === institutionId || !q.institutionId);
      }
      
      console.log("[Firebase] ✅ Loaded", quizzes.length, "quizzes for:", email);
      return quizzes;
    }
    
    console.log("[Firebase] No quizzes found for:", email);
    return [];
  } catch (error) {
    console.error("[Firebase] Error getting quizzes:", error);
    return [];
  }
};

/**
 * Get all published quizzes for an institution
 */
window.fbGetPublishedQuizzes = async function(institutionId) {
  try {
    const quizzesCollection = collection(db, "quizzes");
    const quizzesSnapshot = await getDocs(quizzesCollection);
    
    const publishedQuizzes = [];
    
    quizzesSnapshot.forEach((doc) => {
      const data = doc.data();
      if (data.quizzes) {
        const published = data.quizzes.filter(q => 
          q.status === 'published' && 
          (q.institutionId === institutionId || !q.institutionId)
        );
        publishedQuizzes.push(...published);
      }
    });
    
    console.log("[Firebase] ✅ Found", publishedQuizzes.length, "published quizzes");
    return publishedQuizzes;
  } catch (error) {
    console.error("[Firebase] Error getting published quizzes:", error);
    return [];
  }
};

/**
 * Save quiz attempt/result
 */
window.fbSaveQuizAttempt = async function(studentEmail, quizId, attempt) {
  try {
    const email = resolveEmailKey(studentEmail);
    const attemptRef = doc(collection(db, "quiz_attempts"));
    
    await setDoc(attemptRef, {
      studentEmail: email,
      studentName: attempt.studentName || email,
      quizId: quizId,
      quizTitle: attempt.quizTitle || '',
      score: attempt.score,
      totalPoints: attempt.totalPoints,
      percentage: attempt.percentage,
      correct: attempt.correct,
      total: attempt.total,
      answers: attempt.answers || [],
      details: attempt.details || [],
      completedAt: attempt.submittedAt || new Date().toISOString(),
      duration: attempt.timeTaken || attempt.duration || 0
    });
    
    console.log("[Firebase] âœ… Quiz attempt saved");
    return { success: true };
  } catch (error) {
    console.error("[Firebase] Error saving quiz attempt:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Get all quiz attempts for a quiz
 */
window.fbGetQuizAttempts = async function(quizId) {
  try {
    const attemptsCollection = collection(db, "quiz_attempts");
    const snapshot = await getDocs(attemptsCollection);
    const attempts = [];
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      if (data.quizId === quizId) {
        attempts.push({ id: docSnap.id, ...data });
      }
    });
    attempts.sort((a, b) => new Date(b.completedAt || 0) - new Date(a.completedAt || 0));
    console.log("[Firebase] âœ… Loaded", attempts.length, "attempts for quiz:", quizId);
    return attempts;
  } catch (error) {
    console.warn("[Firebase] Error getting quiz attempts:", error);
    return [];
  }
};

/**
 * Delete a specific quiz attempt by ID
 */
window.fbDeleteQuizAttempt = async function(attemptId) {
  try {
    const attemptRef = doc(db, "quiz_attempts", attemptId);
    await deleteDoc(attemptRef);
    console.log("[Firebase] âœ… Deleted quiz attempt:", attemptId);
    return { success: true };
  } catch (error) {
    console.error("[Firebase] Error deleting quiz attempt:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Reset quiz attempts (either for a specific student or all students for this quiz)
 */
window.fbResetQuizAttempts = async function(quizId, studentEmail = null) {
  try {
    const attemptsCollection = collection(db, "quiz_attempts");
    const snapshot = await getDocs(attemptsCollection);
    const deletePromises = [];
    const targetEmail = studentEmail ? resolveEmailKey(studentEmail) : null;

    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      if (data.quizId === quizId) {
        if (!targetEmail || data.studentEmail === targetEmail) {
          deletePromises.push(deleteDoc(doc(db, "quiz_attempts", docSnap.id)));
        }
      }
    });

    await Promise.all(deletePromises);
    console.log(`[Firebase] âœ… Reset ${deletePromises.length} attempts for quiz ${quizId}`);
    return { success: true, count: deletePromises.length };
  } catch (error) {
    console.error("[Firebase] Error resetting quiz attempts:", error);
    return { success: false, error: error.message };
  }
};

/**
 * Get all quiz attempts for a student
 */
window.fbGetStudentQuizAttempts = async function(studentEmail) {
  try {
    const email = resolveEmailKey(studentEmail);
    const attemptsCollection = collection(db, "quiz_attempts");
    const snapshot = await getDocs(attemptsCollection);
    const attempts = [];
    snapshot.forEach(docSnap => {
      const data = docSnap.data();
      if (data.studentEmail === email) {
        attempts.push({ id: docSnap.id, ...data });
      }
    });
    return attempts;
  } catch (error) {
    console.warn("[Firebase] Error getting student quiz attempts:", error);
    return [];
  }
};

console.log("[Firebase] Quiz management functions loaded");

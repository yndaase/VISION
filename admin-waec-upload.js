// Admin WAEC Upload Script
// Handles PDF uploads to Cloudflare R2 Storage (with API proxy to avoid CORS issues)

const ADMIN_SESSION_KEY = 'vision_admin_at';

function getParsedAdminSession() {
  const raw = sessionStorage.getItem(ADMIN_SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return raw;
  }
}

function getAuthHeader() {
  const adminToken = sessionStorage.getItem(ADMIN_SESSION_KEY);
  const token = adminToken || (session && typeof session === 'object' ? session.token : '');
  return `Bearer ${token || ''}`;
}

function slugifyPart(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function isPdfFile(file) {
  if (!file) return false;
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

// Auth guard - Admin only
const adminSession = sessionStorage.getItem(ADMIN_SESSION_KEY);
const session = adminSession ? getParsedAdminSession() : (typeof checkAuth === 'function' ? checkAuth() : null);
if (!adminSession && (!session || session.role !== 'admin')) {
  window.location.href = '/admin';
  throw new Error('Admin access required');
}

let selectedFile = null;

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  initializeFileUpload();
  loadRecentUploads();
});

// Initialize file upload handlers
function initializeFileUpload() {
  const fileUploadArea = document.getElementById('fileUploadArea');
  const fileInput = document.getElementById('fileInput');
  const uploadForm = document.getElementById('uploadForm');

  // Click to upload
  fileUploadArea.addEventListener('click', () => {
    fileInput.click();
  });

  // File selection
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
      handleFileSelect(file);
    }
  });

  // Drag and drop
  fileUploadArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    fileUploadArea.classList.add('dragover');
  });

  fileUploadArea.addEventListener('dragleave', () => {
    fileUploadArea.classList.remove('dragover');
  });

  fileUploadArea.addEventListener('drop', (e) => {
    e.preventDefault();
    fileUploadArea.classList.remove('dragover');
    
    const file = e.dataTransfer.files[0];
    if (isPdfFile(file)) {
      handleFileSelect(file);
    } else {
      showAlert('error', 'Please upload a PDF file');
    }
  });

  // Form submission
  uploadForm.addEventListener('submit', handleUpload);
}

// Handle file selection
function handleFileSelect(file) {
  if (!isPdfFile(file)) {
    showAlert('error', 'Only PDF files are allowed');
    return;
  }

  if (file.size > 50 * 1024 * 1024) { // 50MB
    showAlert('error', 'File size must be less than 50MB');
    return;
  }

  selectedFile = file;

  // Show file info
  document.getElementById('fileName').textContent = file.name;
  document.getElementById('fileSize').textContent = formatFileSize(file.size);
  document.getElementById('fileInfo').classList.add('show');
}

// Remove selected file
function removeFile() {
  selectedFile = null;
  document.getElementById('fileInput').value = '';
  document.getElementById('fileInfo').classList.remove('show');
}

// Handle form upload
async function handleUpload(e) {
  e.preventDefault();

  if (!selectedFile) {
    showAlert('error', 'Please select a PDF file');
    return;
  }

  const subject = document.getElementById('subject').value;
  const year = document.getElementById('year').value;
  const paperType = document.getElementById('paperType').value;
  const duration = document.getElementById('duration').value;
  const questions = document.getElementById('questions').value;
  const title = document.getElementById('title').value;

  if (!subject || !year || !paperType) {
    showAlert('error', 'Please fill in all required fields');
    return;
  }

  const uploadBtn = document.getElementById('uploadBtn');
  const originalText = uploadBtn.textContent;
  uploadBtn.textContent = 'Uploading...';
  uploadBtn.disabled = true;

  try {
    const id = `waec-${slugifyPart(subject)}-${parseInt(year, 10)}-${slugifyPart(paperType)}`;
    const safeFileName = selectedFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const fileKey = `waec-questions/${id}/${safeFileName}`;
    const contentType = selectedFile.type || 'application/pdf';
    const authHeader = getAuthHeader();

    // 1. Smart Upload Router:
    //    - Files < 4MB go through the API proxy to bypass R2 CORS completely
    //    - Files >= 4MB try direct pre-signed R2 upload first, falling back to the API proxy
    const API_PROXY_LIMIT = 4 * 1024 * 1024; // 4MB
    let uploadSuccess = false;

    if (selectedFile.size >= API_PROXY_LIMIT) {
      uploadBtn.textContent = 'Uploading to R2...';
      try {
        const urlResponse = await fetch(
          `/api/waec-questions?action=get-upload-url&fileKey=${encodeURIComponent(fileKey)}&contentType=${encodeURIComponent(contentType)}`,
          {
            method: 'GET',
            headers: { 'Authorization': authHeader }
          }
        );

        if (urlResponse.ok) {
          const { uploadUrl } = await urlResponse.json();
          const r2Response = await fetch(uploadUrl, {
            method: 'PUT',
            body: selectedFile,
            headers: { 'Content-Type': contentType }
          });

          if (r2Response.ok) {
            uploadSuccess = true;
          } else {
            console.warn('[WAEC Upload] Direct R2 upload failed with status', r2Response.status);
          }
        } else {
          const errData = await urlResponse.json().catch(() => ({}));
          console.warn('[WAEC Upload] Could not get pre-signed URL:', errData.message || errData.error || urlResponse.status);
        }
      } catch (directErr) {
        console.warn('[WAEC Upload] Direct R2 upload error:', directErr.message);
      }
    }

    if (!uploadSuccess) {
      uploadBtn.textContent = 'Uploading via server...';
      const proxyResponse = await fetch(
        `/api/waec-questions?action=upload&fileKey=${encodeURIComponent(fileKey)}&contentType=${encodeURIComponent(contentType)}`,
        {
          method: 'PUT',
          body: selectedFile,
          headers: {
            'Authorization': authHeader,
            'Content-Type': contentType
          }
        }
      );

      if (!proxyResponse.ok) {
        const errData = await proxyResponse.json().catch(() => ({}));
        if (proxyResponse.status === 413) {
          throw new Error('File is larger than 4.5MB and direct R2 upload failed. Check CORS configuration in your Cloudflare R2 bucket.');
        }
        throw new Error(errData.message || errData.error || `Failed to upload file (HTTP ${proxyResponse.status})`);
      }
    }

    const finalBlobUrl = fileKey;

    // 2. Prepare upload metadata
    const uploadData = {
      subject,
      year,
      paperType,
      duration,
      questions: questions ? parseInt(questions, 10) : null,
      title: title || `WAEC ${subject} ${year} - ${paperType}`,
      blobUrl: finalBlobUrl,
      fileName: safeFileName
    };

    // 3. Save metadata to API
    uploadBtn.textContent = 'Saving metadata...';
    const response = await fetch('/api/waec-questions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authHeader
      },
      body: JSON.stringify(uploadData)
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.message || errData.error || `Upload failed (HTTP ${response.status})`);
    }

    const result = await response.json();

    // Success
    showAlert('success', `Successfully uploaded: ${result.question.title}`);
    
    // Reset form
    document.getElementById('uploadForm').reset();
    removeFile();
    
    // Reload recent uploads
    loadRecentUploads();

  } catch (error) {
    console.error('Upload error:', error);
    showAlert('error', `Upload failed: ${error.message}`);
  } finally {
    uploadBtn.textContent = originalText;
    uploadBtn.disabled = false;
  }
}

// Load recent uploads
async function loadRecentUploads() {
  try {
    const response = await fetch('/api/waec-questions', {
      headers: {
        'Authorization': getAuthHeader()
      }
    });

    if (!response.ok) {
      throw new Error('Failed to load uploads');
    }

    const data = await response.json();
    const questions = data.questions || [];

    // Sort by upload date (newest first)
    questions.sort((a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt));

    // Display recent 10
    const recentQuestions = questions.slice(0, 10);
    renderUploadedList(recentQuestions);

  } catch (error) {
    console.error('Error loading uploads:', error);
  }
}

// Render uploaded list
function renderUploadedList(questions) {
  const container = document.getElementById('uploadedList');

  if (questions.length === 0) {
    container.innerHTML = '<p style="color: var(--text-muted); text-align: center; padding: 2rem;">No uploads yet</p>';
    return;
  }

  container.innerHTML = questions.map(q => `
    <div class="uploaded-item">
      <div class="item-info">
        <div class="item-title">${q.title}</div>
        <div class="item-meta">
          ${q.subject} • ${q.year} • ${q.paperType} • 
          Uploaded ${formatDate(q.uploadedAt)}
        </div>
      </div>
      <button class="btn-delete" onclick="deleteQuestion('${q.id}')">Delete</button>
    </div>
  `).join('');
}

// Delete question
async function deleteQuestion(questionId) {
  if (!confirm('Are you sure you want to delete this question? This action cannot be undone.')) {
    return;
  }

  try {
    const response = await fetch(`/api/waec-questions?id=${encodeURIComponent(questionId)}`, {
      method: 'DELETE',
      headers: {
        'Authorization': getAuthHeader()
      }
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.message || errData.error || `Failed to delete question (HTTP ${response.status})`);
    }

    showAlert('success', 'Question deleted successfully');
    loadRecentUploads();

  } catch (error) {
    console.error('Delete error:', error);
    showAlert('error', `Delete failed: ${error.message}`);
  }
}

// Utility: Convert file to base64
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Utility: Format file size
function formatFileSize(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
}

// Utility: Format date
function formatDate(dateString) {
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins} min ago`;
  if (diffHours < 24) return `${diffHours} hour${diffHours > 1 ? 's' : ''} ago`;
  if (diffDays < 7) return `${diffDays} day${diffDays > 1 ? 's' : ''} ago`;
  
  return date.toLocaleDateString('en-US', { 
    year: 'numeric', 
    month: 'short', 
    day: 'numeric' 
  });
}

// Show alert message
function showAlert(type, message) {
  const alertId = type === 'success' ? 'alertSuccess' : 'alertError';
  const alert = document.getElementById(alertId);
  
  alert.textContent = message;
  alert.classList.add('show');

  setTimeout(() => {
    alert.classList.remove('show');
  }, 5000);
}

// Export for global access
window.removeFile = removeFile;
window.deleteQuestion = deleteQuestion;

import {
  collection,
  addDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { db } from "./firebase";

export async function getAdminRoster() {
  const [workersSnapshot, usersSnapshot] = await Promise.all([
    getDocs(collection(db, "workers")),
    getDocs(collection(db, "users")),
  ]);

  const workers = workersSnapshot.docs.map((item) => ({
    id: item.id,
    ...item.data(),
  }));
  const teamLeaders = usersSnapshot.docs
    .map((item) => ({ uid: item.id, ...item.data() }))
    .filter((user) => ["teamleader", "teamLeader"].includes(user.role));

  return { workers, teamLeaders };
}

export async function getAdminSites() {
  const snapshot = await getDocs(collection(db, "sites"));
  return snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));
}

export async function addSite(name) {
  const cleanName = String(name || "").trim().replace(/\s+/g, " ");
  if (!cleanName) throw new Error("Enter a site name.");
  if (cleanName.length > 80) throw new Error("Site names must be 80 characters or fewer.");
  const siteId = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!siteId) throw new Error("Use at least one letter or number in the site name.");
  const siteRef = doc(db, "sites", siteId);
  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(siteRef);
    if (existing.exists() && existing.data().active !== false) {
      throw new Error(`The site “${existing.data().name || cleanName}” already exists.`);
    }
    const siteData = { name: cleanName, active: true, updatedAt: serverTimestamp() };
    if (existing.exists()) transaction.update(siteRef, siteData);
    else transaction.set(siteRef, { ...siteData, createdAt: serverTimestamp() });
  });
}

export async function createWorker({ id, name, role, rate, site, teamLeaderEmployeeId }) {
  const workerId = String(id || "").trim().toUpperCase();
  const cleanName = String(name || "").trim();
  const cleanLeaderId = String(teamLeaderEmployeeId || "").trim().toUpperCase();
  const dailyRate = Number(rate);

  if (!/^[A-Z0-9_-]+$/.test(workerId)) {
    throw new Error("Worker ID can contain letters, numbers, hyphens, and underscores.");
  }
  if (!cleanName || !cleanLeaderId || !Number.isFinite(dailyRate) || dailyRate < 0) {
    throw new Error("Enter the worker name, daily rate, and assigned team leader.");
  }

  const workerRef = doc(db, "workers", workerId);
  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(workerRef);
    if (existing.exists()) {
      throw new Error(`Labour ID ${workerId} already exists.`);
    }
    transaction.set(workerRef, {
      name: cleanName,
      role: String(role || "Worker").trim() || "Worker",
      rate: dailyRate,
      site: String(site || "").trim(),
      teamLeaderEmployeeId: cleanLeaderId,
      active: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
}

export async function updateWorker(workerId, changes) {
  const allowed = {};
  if (typeof changes.active === "boolean") allowed.active = changes.active;
  if (typeof changes.name === "string") allowed.name = changes.name.trim();
  if (typeof changes.role === "string") allowed.role = changes.role.trim() || "Worker";
  if (changes.rate !== undefined) {
    const rate = Number(changes.rate);
    if (!Number.isFinite(rate) || rate < 0) throw new Error("Enter a valid non-negative daily rate.");
    allowed.rate = rate;
  }
  if (typeof changes.site === "string") allowed.site = changes.site.trim();
  if (typeof changes.teamLeaderEmployeeId === "string") {
    allowed.teamLeaderEmployeeId = changes.teamLeaderEmployeeId.trim().toUpperCase();
  }
  if (typeof allowed.name === "string" && !allowed.name) throw new Error("Worker name cannot be empty.");
  if (Object.keys(allowed).length === 0) return;
  allowed.updatedAt = serverTimestamp();
  await updateDoc(doc(db, "workers", workerId), allowed);
}

export async function updateSiteStatus(siteId, active) {
  if (typeof active !== "boolean") throw new Error("Choose an active or inactive site status.");
  await updateDoc(doc(db, "sites", siteId), { active, updatedAt: serverTimestamp() });
}

export async function updateTeamLeaderAccount({ uid, name }) {
  const cleanName = String(name || "").trim();
  if (!uid || !cleanName) throw new Error("Choose a team leader and enter their name.");
  await updateDoc(doc(db, "users", uid), { name: cleanName, updatedAt: serverTimestamp() });
  return { uid, name: cleanName, passwordUpdated: false };
}

export async function updateTeamLeaderStatus(uid, status) {
  if (!["active", "disabled"].includes(status)) {
    throw new Error("Choose a valid team leader status.");
  }
  await updateDoc(doc(db, "users", uid), { status });
}

export async function requestWorkerRemoval(worker, leader) {
  return addDoc(collection(db, "employeeRemovalRequests"), {
    employeeId: worker.id,
    employeeName: worker.name || "",
    teamLeaderId: String(leader.employeeId || "").trim().toUpperCase(),
    teamLeaderName: leader.name || "",
    status: "pending",
    requestedAt: serverTimestamp(),
  });
}

export async function getEmployeeRemovalRequests() {
  const snapshot = await getDocs(collection(db, "employeeRemovalRequests"));
  return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}

const passwordChangeRequests = collection(db, "passwordChangeRequests");

export function watchPasswordChangeRequest(employeeId, onChange, onError) {
  const id = String(employeeId || "").trim().toUpperCase();
  if (!id) return () => {};
  return onSnapshot(doc(db, "passwordChangeRequests", id), (snapshot) => {
    onChange(snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null);
  }, onError);
}

export async function requestPasswordChange(employeeId, employeeName) {
  const id = String(employeeId || "").trim().toUpperCase();
  if (!id) throw new Error("Your employee ID is missing. Sign in again.");
  const requestRef = doc(db, "passwordChangeRequests", id);
  const existing = await getDoc(requestRef);
  if (existing.exists() && ["pending", "approved"].includes(existing.data().status)) {
    throw new Error(existing.data().status === "pending" ? "Your password change request is waiting for admin approval." : "Your password change is already approved. Use the form below to change it.");
  }
  const requestData = {
    employeeId: id,
    employeeName: String(employeeName || "Team leader"),
    status: "pending",
    requestedAt: serverTimestamp(),
  };
  if (existing.exists()) {
    await updateDoc(requestRef, { status: "pending", requestedAt: serverTimestamp() });
  } else {
    await setDoc(requestRef, requestData);
  }
}

export async function getPasswordChangeRequests() {
  const snapshot = await getDocs(passwordChangeRequests);
  return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
}

export async function decidePasswordChangeRequest(request, status) {
  if (!["approved", "rejected"].includes(status)) throw new Error("Choose approve or reject.");
  await updateDoc(doc(db, "passwordChangeRequests", request.id), {
    status,
    reviewedAt: serverTimestamp(),
  });
}

export async function completePasswordChangeRequest(employeeId) {
  const id = String(employeeId || "").trim().toUpperCase();
  await updateDoc(doc(db, "passwordChangeRequests", id), {
    status: "completed",
    completedAt: serverTimestamp(),
  });
}

export async function decideEmployeeRemoval(request, status) {
  if (!["approved", "rejected"].includes(status)) throw new Error("Choose approve or reject.");
  const requestRef = doc(db, "employeeRemovalRequests", request.id);
  await runTransaction(db, async transaction => {
    const workerRef = doc(db, "workers", request.employeeId);
    const requestSnapshot = await transaction.get(requestRef);
    if (!requestSnapshot.exists() || requestSnapshot.data().status !== "pending") throw new Error("This request has already been reviewed.");
    if (status === "approved") transaction.update(workerRef, { active: false, updatedAt: serverTimestamp() });
    transaction.update(requestRef, { status, reviewedAt: serverTimestamp() });
  });
}

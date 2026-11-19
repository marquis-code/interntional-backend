/**
 * Repair and seed the UniVerse university/programme catalogue.
 *
 * - Removes test universities and non-MLS programmes.
 * - Adds accredited Nigerian universities that offer Medical Laboratory Science.
 * - Ensures every university has a "Medical Laboratory Science (BMLS)" programme.
 * - Repairs users/students that reference a missing or mismatched programme.
 *
 * Usage:
 *   node seed-universe-real.js --dry-run   # show what would change
 *   node seed-universe-real.js             # apply changes (writes a backup first)
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const DRY_RUN = process.argv.includes('--dry-run');

const UNIVERSITIES = [
  { name: 'Abia State University, Uturu (ABSU)', location: 'Abia State' },
  { name: 'Afe Babalola University, Ado-Ekiti (ABUAD)', location: 'Ekiti State' },
  { name: 'Ahmadu Bello University, Zaria (ABU)', location: 'Kaduna State' },
  { name: 'Al-Hikmah University, Ilorin (AL-HIKMAH)', location: 'Kwara State' },
  { name: 'Ambrose Alli University, Ekpoma (AAU)', location: 'Edo State' },
  { name: 'Babcock University, Ilishan-Remo (BABCOCK)', location: 'Ogun State' },
  { name: 'Bayero University, Kano (BUK)', location: 'Kano State' },
  { name: 'Covenant University (CU)', location: 'Ota, Ogun State' },
  { name: 'Delta State University, Abraka (DELSU)', location: 'Delta State' },
  { name: 'Ebonyi State University, Abakaliki (EBSU)', location: 'Ebonyi State' },
  { name: 'Elizade University, Ilara-Mokin (ELIZADE)', location: 'Ondo State' },
  { name: 'Federal University of Lafia (FULAFIA)', location: 'Nasarawa State' },
  { name: 'Federal University of Technology, Owerri (FUTO)', location: 'Imo State' },
  { name: 'Gregory University, Uturu (GREGORY)', location: 'Abia State' },
  { name: 'Igbinedion University, Okada (IGBINEDION)', location: 'Edo State' },
  { name: 'Imo State University, Owerri (IMSU)', location: 'Imo State' },
  { name: 'Ladoke Akintola University of Technology, Ogbomoso (LAUTECH)', location: 'Oyo State' },
  { name: 'Lagos State University, Ojo (LASU)', location: 'Lagos State' },
  { name: 'Madonna University, Elele (MADONNA)', location: 'Rivers State' },
  { name: 'Modibbo Adama University, Yola (MAU)', location: 'Adamawa State' },
  { name: 'Niger Delta University, Wilberforce Island (NDU)', location: 'Bayelsa State' },
  { name: 'Nnamdi Azikiwe University, Awka (UNIZIK)', location: 'Anambra State' },
  { name: 'Obafemi Awolowo University, Ile-Ife (OAU)', location: 'Osun State' },
  { name: 'Olabisi Onabanjo University, Ago-Iwoye (OOU)', location: 'Ogun State' },
  { name: 'Rivers State University, Port Harcourt (RSU)', location: 'Rivers State' },
  { name: 'University of Benin, Benin City (UNIBEN)', location: 'Edo State' },
  { name: 'University of Calabar (UNICAL)', location: 'Cross River State' },
  { name: 'University of Ibadan (UI)', location: 'Oyo State' },
  { name: 'University of Ilorin (UNILORIN)', location: 'Kwara State' },
  { name: 'University of Jos (UNIJOS)', location: 'Plateau State' },
  { name: 'University of Lagos (UNILAG)', location: 'Lagos State' },
  { name: 'University of Maiduguri (UNIMAID)', location: 'Borno State' },
  { name: 'University of Medical Sciences, Ondo (UNIMED)', location: 'Ondo State' },
  { name: 'University of Nigeria, Nsukka (UNN)', location: 'Enugu State' },
  { name: 'University of Port Harcourt (UNIPORT)', location: 'Rivers State' },
  { name: 'University of Uyo (UNIUYO)', location: 'Akwa Ibom State' },
  { name: 'Usmanu Danfodiyo University, Sokoto (UDUSOK)', location: 'Sokoto State' },
  { name: 'Achievers University, Owo (ACHIEVERS)', location: 'Ondo State' },
];

const PROGRAMME_NAME = 'Medical Laboratory Science (BMLS)';
const PROGRAMME_DEPARTMENT = 'Medical Laboratory Science';

const normalizeName = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const isFakeUniversity = (name) => /^(test uni|university of medlabconvo)$/i.test(String(name).trim());
const isTestEmail = (email) => /@(example\.com|test\.com)$/i.test(String(email || ''));

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not configured');

  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const universities = db.collection('universities');
  const programmes = db.collection('programmes');
  const users = db.collection('users');
  const students = db.collection('students');

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = {
    createdAt: new Date().toISOString(),
    universities: await universities.find({}).toArray(),
    programmes: await programmes.find({}).toArray(),
    students: await students.find({}).toArray(),
    users: await users
      .find({}, { projection: { email: 1, universityId: 1, programmeId: 1 } })
      .toArray(),
  };

  const summary = {
    dryRun: DRY_RUN,
    universitiesUpserted: 0,
    fakeUniversitiesRemoved: 0,
    programmesUpserted: 0,
    staleProgrammesRemoved: 0,
    usersRepaired: 0,
    usersCleared: 0,
    studentsRepaired: 0,
    studentsRemoved: 0,
  };

  if (!DRY_RUN) {
    const backupDir = path.join(__dirname, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, `universe-backup-${timestamp}.json`);
    fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2));
    console.log(`Backup written to ${backupPath}`);
  }

  // 1. Upsert the canonical universities, matching existing names by a
  //    parenthetical/punctuation-insensitive key.
  const existing = await universities.find({}).toArray();
  const byKey = new Map();
  for (const university of existing) {
    byKey.set(normalizeName(university.name), university);
  }

  const resolved = [];
  for (const item of UNIVERSITIES) {
    const key = normalizeName(item.name);
    const match = byKey.get(key);
    if (match) {
      if (!DRY_RUN) {
        await universities.updateOne(
          { _id: match._id },
          { $set: { name: item.name, location: item.location, status: 'active', updatedAt: new Date() } },
        );
      }
      resolved.push({ _id: match._id, name: item.name });
    } else {
      let id = new mongoose.Types.ObjectId();
      if (!DRY_RUN) {
        const result = await universities.insertOne({
          _id: id,
          name: item.name,
          location: item.location,
          status: 'active',
          createdAt: new Date(),
          updatedAt: new Date(),
          __v: 0,
        });
        id = result.insertedId;
      }
      resolved.push({ _id: id, name: item.name });
    }
    summary.universitiesUpserted += 1;
  }

  const resolvedIds = new Set(resolved.map((u) => u._id.toString()));
  const resolvedById = new Map(resolved.map((u) => [u._id.toString(), u]));

  // 2. Ensure a BMLS programme exists for each canonical university.
  const bmlsByUniversity = new Map();
  for (const university of resolved) {
    const existingProgramme = await programmes.findOne({
      universityId: university._id,
      name: { $regex: 'medical laboratory science|bmls', $options: 'i' },
    });

    if (existingProgramme) {
      if (!DRY_RUN) {
        await programmes.updateOne(
          { _id: existingProgramme._id },
          {
            $set: {
              name: PROGRAMME_NAME,
              department: PROGRAMME_DEPARTMENT,
              status: 'active',
              updatedAt: new Date(),
            },
          },
        );
      }
      bmlsByUniversity.set(university._id.toString(), existingProgramme);
    } else {
      const doc = {
        _id: new mongoose.Types.ObjectId(),
        name: PROGRAMME_NAME,
        department: PROGRAMME_DEPARTMENT,
        universityId: university._id,
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
        __v: 0,
      };
      if (!DRY_RUN) await programmes.insertOne(doc);
      bmlsByUniversity.set(university._id.toString(), doc);
    }
    summary.programmesUpserted += 1;
  }

  // 3. Repair users and students whose programme is missing or does not
  //    belong to their university.
  const repairProfile = async (collection, record, label) => {
    const universityId = record.universityId ? record.universityId.toString() : null;
    if (!universityId) return;

    if (!resolvedIds.has(universityId)) {
      if (isTestEmail(record.email)) {
        // Test users simply lose the dangling reference; test students on a
        // removed university are deleted in step 6.
        if (label === 'user') {
          if (!DRY_RUN) {
            await collection.updateOne(
              { _id: record._id },
              { $unset: { universityId: 1, programmeId: 1 } },
            );
          }
          summary.usersCleared += 1;
        }
      } else {
        console.warn(`[warn] ${label} ${record.email || record._id} references a missing university`);
      }
      return;
    }

    const expectedProgramme = bmlsByUniversity.get(universityId);
    if (!expectedProgramme) return;

    const currentProgrammeId = record.programmeId ? record.programmeId.toString() : null;
    let currentProgramme = null;
    if (currentProgrammeId) {
      currentProgramme = await programmes.findOne({ _id: record.programmeId });
    }
    const isBmlsProgramme =
      currentProgramme && /medical laboratory science|bmls/i.test(currentProgramme.name || '');
    const validPair =
      isBmlsProgramme &&
      currentProgramme.universityId &&
      currentProgramme.universityId.toString() === universityId;

    if (!validPair) {
      if (DRY_RUN) {
        console.log(
          `[dry] ${label} ${record.email || record._id}: ${currentProgramme?.name || 'none'} -> ${expectedProgramme.name}`,
        );
      }
      if (!DRY_RUN) {
        await collection.updateOne(
          { _id: record._id },
          { $set: { programmeId: expectedProgramme._id, updatedAt: new Date() } },
        );
      }
      if (label === 'user') summary.usersRepaired += 1;
      else summary.studentsRepaired += 1;
    }
  };

  for (const user of backup.users) {
    await repairProfile(users, user, 'user');
  }
  for (const student of backup.students) {
    await repairProfile(students, student, 'student');
  }

  // 4. Remove test universities that are no longer referenced.
  for (const university of backup.universities) {
    if (!isFakeUniversity(university.name)) continue;
    const [userRefs, studentRefs] = await Promise.all([
      users.countDocuments({ universityId: university._id }),
      students.countDocuments({ universityId: university._id }),
    ]);
    if (userRefs || studentRefs) {
      console.warn(
        `[warn] keeping test university "${university.name}" because it is still referenced (users=${userRefs}, students=${studentRefs})`,
      );
      continue;
    }
    if (!DRY_RUN) await universities.deleteOne({ _id: university._id });
    summary.fakeUniversitiesRemoved += 1;
  }

  // 5. Remove non-BMLS programmes once nothing references them.
  const keepProgrammeIds = new Set(
    [...bmlsByUniversity.values()].map((programme) => programme._id.toString()),
  );
  for (const programme of backup.programmes) {
    if (keepProgrammeIds.has(programme._id.toString())) continue;
    const [userRefs, studentRefs] = await Promise.all([
      users.countDocuments({ programmeId: programme._id }),
      students.countDocuments({ programmeId: programme._id }),
    ]);
    if (userRefs || studentRefs) {
      console.warn(
        `[warn] keeping programme "${programme.name}" because it is still referenced (users=${userRefs}, students=${studentRefs})`,
      );
      continue;
    }
    if (!DRY_RUN) await programmes.deleteOne({ _id: programme._id });
    summary.staleProgrammesRemoved += 1;
  }

  // 6. Remove test students left behind on fake universities.
  const remainingStudentIds = backup.students
    .filter((student) => student.universityId && !resolvedIds.has(student.universityId.toString()))
    .filter((student) => isTestEmail(student.email))
    .map((student) => student._id);
  if (remainingStudentIds.length) {
    if (DRY_RUN) {
      summary.studentsRemoved += remainingStudentIds.length;
    } else {
      summary.studentsRemoved += (
        await students.deleteMany({ _id: { $in: remainingStudentIds } })
      ).deletedCount;
    }
  }

  console.log(JSON.stringify(summary, null, 2));

  const finalUniversities = await universities.countDocuments();
  const finalProgrammes = await programmes.countDocuments();
  console.log(`Final catalogue: ${finalUniversities} universities, ${finalProgrammes} programmes`);

  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});

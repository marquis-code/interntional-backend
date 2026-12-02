import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { University, UniversityDocument, Programme, ProgrammeDocument, Student, StudentDocument } from './universe.schema';

const NAME_COLLATION = { locale: 'en', strength: 2 };

@Injectable()
export class UniverseService {
  constructor(
    @InjectModel(University.name) private universityModel: Model<UniversityDocument>,
    @InjectModel(Programme.name) private programmeModel: Model<ProgrammeDocument>,
    @InjectModel(Student.name) private studentModel: Model<StudentDocument>,
  ) {}

  // --- Universities ---
  async getUniversities() {
    return this.universityModel
      .find({})
      .collation(NAME_COLLATION)
      .sort({ name: 1 })
      .exec();
  }

  async findActiveUniversity(id: string) {
    if (!id || !Types.ObjectId.isValid(id)) return null;
    return this.universityModel.findOne({ _id: id, status: 'active' }).exec();
  }

  async createUniversity(data: any) {
    return this.universityModel.create({ ...data, name: data?.name?.trim() });
  }

  async updateUniversity(id: string, data: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid university id.');
    return this.universityModel
      .findByIdAndUpdate(
        id,
        { ...data, ...(data?.name ? { name: data.name.trim() } : {}) },
        { new: true },
      )
      .exec();
  }

  async deleteUniversity(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid university id.');
    return this.universityModel.findByIdAndDelete(id).exec();
  }

  // --- Programmes ---
  async getProgrammes(universityId?: string) {
    const filter: any = {};
    if (universityId) {
      if (!Types.ObjectId.isValid(universityId)) return [];
      filter.$or = [
        { universityId: new Types.ObjectId(universityId) },
        { appliesToAllUniversities: true },
      ];
    }
    return this.programmeModel
      .find(filter)
      .collation(NAME_COLLATION)
      .sort({ name: 1 })
      .populate('universityId')
      .exec();
  }

  async findActiveProgramme(id: string) {
    if (!id || !Types.ObjectId.isValid(id)) return null;
    return this.programmeModel.findOne({ _id: id, status: 'active' }).exec();
  }

  async createProgramme(data: any) {
    const appliesToAll = data?.appliesToAllUniversities === true;
    if (!appliesToAll && (!data?.universityId || !Types.ObjectId.isValid(data.universityId))) {
      throw new BadRequestException('Select a university, or mark the programme as applying to all universities.');
    }
    return this.programmeModel.create({
      ...data,
      name: data?.name?.trim(),
      appliesToAllUniversities: appliesToAll,
      universityId: appliesToAll ? undefined : new Types.ObjectId(data.universityId),
    });
  }

  async updateProgramme(id: string, data: any) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid programme id.');
    const update: any = { ...data, ...(data?.name ? { name: data.name.trim() } : {}) };
    if (data?.appliesToAllUniversities === true) {
      update.appliesToAllUniversities = true;
      update.universityId = null;
    } else if (update.universityId) {
      if (!Types.ObjectId.isValid(update.universityId)) {
        throw new BadRequestException('Invalid university id.');
      }
      update.universityId = new Types.ObjectId(update.universityId);
    }
    return this.programmeModel.findByIdAndUpdate(id, update, { new: true }).exec();
  }

  async deleteProgramme(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException('Invalid programme id.');
    return this.programmeModel.findByIdAndDelete(id).exec();
  }

  // --- Students ---
  async getStudents() { return this.studentModel.find().populate('universityId').populate('programmeId').exec(); }
  async createStudent(data: any) { return this.studentModel.create(data); }
  async updateStudent(id: string, data: any) { return this.studentModel.findByIdAndUpdate(id, data, { new: true }).exec(); }
  async deleteStudent(id: string) { return this.studentModel.findByIdAndDelete(id).exec(); }
}

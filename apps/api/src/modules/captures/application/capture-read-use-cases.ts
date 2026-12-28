import type {
  CaptureModelArtifact,
  CaptureProcessingJob,
  CaptureReadRepository,
  DishCapture,
  DishCapturePhoto,
  DishProcessingStatus,
  ModelArtifactStorage,
  PhotoStorage,
} from "../domain/capture.js";

export class CaptureReadUseCases {
  constructor(
    private readonly repository: CaptureReadRepository,
    private readonly storage: PhotoStorage,
    private readonly modelStorage: ModelArtifactStorage,
  ) {}

  async listByDish(restaurantId: string, dishId: string): Promise<DishCapture[] | null> {
    const exists = await this.repository.dishExists(restaurantId, dishId);
    if (!exists) return null;
    return this.repository.listByDish(restaurantId, dishId);
  }

  async listDishProcessingStatuses(restaurantId: string): Promise<DishProcessingStatus[]> {
    return this.repository.listDishProcessingStatuses(restaurantId);
  }

  async getDishProcessingStatus(
    restaurantId: string,
    dishId: string,
  ): Promise<DishProcessingStatus | null> {
    return this.repository.findDishProcessingStatus(restaurantId, dishId);
  }

  async getProcessingJob(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<CaptureProcessingJob | null> {
    return this.repository.findProcessingJob(restaurantId, dishId, captureId);
  }

  async readModelArtifactContent(
    restaurantId: string,
    dishId: string,
    captureId: string,
  ): Promise<{ artifact: CaptureModelArtifact; content: Buffer } | null> {
    const artifact = await this.repository.findModelArtifact(restaurantId, dishId, captureId);
    if (!artifact || artifact.validationStatus !== "passed") return null;
    const content = await this.modelStorage.read(artifact.storageKey);
    if (!content) return null;
    return { artifact, content };
  }

  async readPhotoContent(
    restaurantId: string,
    dishId: string,
    captureId: string,
    photoId: string,
  ): Promise<{ photo: DishCapturePhoto; content: Buffer } | null> {
    const photo = await this.repository.findPhoto(restaurantId, dishId, captureId, photoId);
    if (!photo) return null;
    const content = await this.storage.read(photo.storageKey);
    if (!content) return null;
    return { photo, content };
  }
}

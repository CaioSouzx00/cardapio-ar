declare module "gltf-validator" {
  export type GlTfValidatorSeverity = 0 | 1 | 2 | 3;

  export interface GlTfValidatorMessage {
    code: string;
    message: string;
    severity: GlTfValidatorSeverity;
    pointer?: string;
  }

  export interface GlTfValidationResult {
    uri?: string;
    mimeType?: "model/gltf+json" | "model/gltf-binary";
    validatorVersion: string;
    issues: {
      numErrors: number;
      numWarnings: number;
      numInfos: number;
      numHints: number;
      messages: GlTfValidatorMessage[];
    };
    info?: {
      version: string;
      extensionsUsed?: string[];
      extensionsRequired?: string[];
      resources?: Array<{ mimeType?: string; byteLength?: number }>;
    };
  }

  export function version(): string;
  export function supportedExtensions(): string[];
  export function validateBytes(
    data: Uint8Array,
    options?: {
      uri?: string;
      format?: "glb" | "gltf";
      writeTimestamp?: boolean;
      maxIssues?: number;
    },
  ): Promise<GlTfValidationResult>;
}

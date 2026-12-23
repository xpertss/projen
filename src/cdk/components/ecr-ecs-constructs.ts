import { Component } from 'projen';
import type { Project } from 'projen';
import { StarterFile } from '../../common/starter-file';
import { EcrEcsOptions } from '../options';

/**
 * Reusable construct helper for an ECR repo + Fargate ECS cluster/service
 * standing up a container image. `externalImageSource` controls whether the
 * service pulls an externally-published image (infra-only projects) or one
 * built from this project's own source (app projects). A stub, written once.
 */
export class EcrEcsConstructs extends Component {
  constructor(project: Project, options: EcrEcsOptions = {}) {
    super(project, 'EcrEcsConstructs');

    const externalImageSource = options.externalImageSource ?? true;
    new StarterFile(project, 'src/constructs/ecr-ecs.ts', [
      'import { Construct } from "constructs";',
      'import * as ecr from "aws-cdk-lib/aws-ecr";',
      'import * as ecs from "aws-cdk-lib/aws-ecs";',
      '',
      'export interface EcrEcsServiceProps {',
      '  readonly vpcId?: string;',
      externalImageSource
        ? '  readonly imageTag?: string; // externally-built image tag to deploy'
        : "  readonly imageDirectory: string; // path to a Dockerfile built from this project's source",
      '}',
      '',
      'export class EcrEcsService extends Construct {',
      '  public readonly repository: ecr.IRepository;',
      '  public readonly cluster: ecs.Cluster;',
      '',
      '  constructor(scope: Construct, id: string, props: EcrEcsServiceProps) {',
      '    super(scope, id);',
      '',
      externalImageSource
        ? '    this.repository = ecr.Repository.fromRepositoryName(this, "Repository", id);'
        : '    this.repository = new ecr.Repository(this, "Repository");',
      '    this.cluster = new ecs.Cluster(this, "Cluster");',
      '    // TODO: wire up a FargateTaskDefinition/FargateService using this.repository',
      '  }',
      '}',
    ]);
  }
}

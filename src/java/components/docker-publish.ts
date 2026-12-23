import { Component, github } from 'projen';
import { noteWorkflowPurpose } from '../../common/workflow-purpose';
import type { JavaMavenProject } from '../java-maven-base';

const DOCKER_HUB = 'docker.io';

export interface DockerPublishOptions {
  /**
   * Where the image goes: a registry host, with the namespace if the registry
   * has them (`docker.io/acme`). The image is `<dockerRegistry>/<project name>`.
   * @default - `docker.io/<the DOCKER_USERNAME secret>`
   */
  readonly dockerRegistry?: string;
}

/**
 * On-demand build+push of a Docker image, defaulting to Docker Hub. The image
 * is built from the `Dockerfile` at the repo root, which is yours to write,
 * and tagged with the commit. For ghcr.io, `GhcrImagePublish` also scans,
 * signs and attests the image.
 */
export class DockerPublish extends Component {
  constructor(project: JavaMavenProject, options: DockerPublishOptions = {}) {
    super(project, 'DockerPublish');

    const gh = project.github;
    if (!gh) {
      throw new Error('DockerPublish requires GitHub integration');
    }

    const registry = (options.dockerRegistry ?? DOCKER_HUB).replace(/\/+$/, '');
    // Docker Hub has no images outside a namespace, so a bare host means the
    // account that logs in.
    const useAccount = registry === DOCKER_HUB;
    const image = `${registry}${useAccount ? '/$DOCKER_USERNAME' : ''}/$IMAGE_NAME:$IMAGE_TAG`;
    // `$NAME`, not `${NAME}`: projen's task shell does not expand the braces.
    const publishTask = project.addTask('publish:docker', {
      exec: `mvn -B package && docker build -t ${image} . && docker push ${image}`,
    });

    const publishWorkflow = new github.TaskWorkflow(gh, {
      name: 'publish-docker',
      jobId: 'publish',
      task: publishTask,
      triggers: { workflowDispatch: {} },
      permissions: { contents: github.workflows.JobPermission.READ },
      preBuildSteps: [
        ...project.ciSetupSteps,
        {
          name: 'Docker login',
          uses: 'docker/login-action@v4',
          with: {
            // The host only: Docker looks credentials up by host.
            registry: registry.split('/')[0],
            username: '${{ secrets.DOCKER_USERNAME }}',
            password: '${{ secrets.DOCKER_PASSWORD }}',
          },
        },
      ],
      env: {
        ...(useAccount ? { DOCKER_USERNAME: '${{ secrets.DOCKER_USERNAME }}' } : {}),
        IMAGE_NAME: project.name,
        IMAGE_TAG: '${{ github.sha }}',
      },
    });
    noteWorkflowPurpose(
      publishWorkflow.file,
      'Build and push the container image on demand.',
    );
  }
}

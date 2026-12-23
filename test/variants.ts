import { Project } from 'projen';
import {
  CdkAppProject,
  CdkInfraProject,
  ContainerImageProject,
  DeployableRelease,
  DnfRepositorySiteProject,
  GhcrImagePublish,
  GitHubActionProject,
  GraalVmNativeImage,
  JavaAppProject,
  JavaLibraryProject,
  JavaMavenProject,
  JavaServiceProject,
  JavaSpringBootProject,
  OpenApiContractProject,
  RpmBuildArch,
  RpmPackage,
  VueViteAppProject,
} from '../src';

const JAVA = { name: 'acme', groupId: 'com.example', artifactId: 'acme' };
const CENTRAL = {
  description: 'An Acme project',
  url: 'https://github.com/acme/acme',
  developers: [{ name: 'Test Dev' }],
};
const PKG = { name: 'acme-server', summary: 'Acme server', description: 'The Acme server.' };

/**
 * One project of every type, with the components that add files or tasks, for
 * the tests that check everything the package generates. Add new types here.
 */
export const VARIANTS: Record<string, (outdir?: string) => Project> = {
  'action': (outdir) => new GitHubActionProject({
    outdir,
    name: 'acme-action',
    description: 'An action',
    sonarHostUrl: 'https://sonar.example.org',
    dogfood: { scenario: [{ name: 'Run', inputs: {}, assertions: ['true'] }], cleanup: ['true'] },
  }),
  'cdk app': (outdir) => new CdkAppProject({ outdir, name: 'acme-app', database: { engine: 'postgres' } }),
  'cdk infra': (outdir) => new CdkInfraProject({ outdir, name: 'acme-infra', ecrEcs: { enabled: true }, edgeResources: ['cloudfront', 'sqs'] }),
  'container images': (outdir) => new ContainerImageProject({ outdir, name: 'acme-images' }),
  'dnf site': (outdir) => new DnfRepositorySiteProject({
    outdir,
    name: 'acme-packages',
    keyName: 'RPM-GPG-KEY-acme',
    sources: [{ repo: 'acme/acme-server' }],
    localPackages: [PKG],
  }),
  'java app': (outdir) => new JavaAppProject({ ...JAVA, outdir }),
  'java library': (outdir) => new JavaLibraryProject({ ...JAVA, ...CENTRAL, outdir }),
  'java maven, multi-module': (outdir) => {
    const project = new JavaMavenProject({ ...JAVA, outdir });
    project.addModule({ dir: 'core', artifactId: 'acme-core' });
    return project;
  },
  'java native cli': (outdir) => {
    const project = new JavaMavenProject({ ...JAVA, outdir });
    project.addDependency('info.picocli/picocli@4.7.7');
    new GraalVmNativeImage(project, { mainClass: 'com.example.Main' });
    new RpmPackage(project, {
      ...PKG,
      buildArch: RpmBuildArch.X86_64,
      files: [{ source: 'dist/native/acme-linux-x86_64', dest: '/usr/bin/acme', mode: '0755' }],
    });
    new DeployableRelease(project);
    return project;
  },
  'java service': (outdir) => new JavaServiceProject({ ...JAVA, outdir, cdkDeployTargetRepo: 'acme/infra' }),
  'java spring boot, released as rpm and image': (outdir) => {
    const project = new JavaSpringBootProject({ ...JAVA, outdir });
    new RpmPackage(project, PKG);
    new GhcrImagePublish(project, { imageName: 'acme-server' });
    new DeployableRelease(project, { indexRepo: 'acme/acme-packages' });
    return project;
  },
  'openapi contract': (outdir) => new OpenApiContractProject({
    ...JAVA,
    ...CENTRAL,
    outdir,
    specs: [{ name: 'runner' }, { name: 'job' }],
    typescriptClient: { packageName: '@acme/api-client' },
  }),
  'vue vite app': (outdir) => new VueViteAppProject({ outdir, name: '@acme/web', vendorDirs: ['vendor/widgets'], sonarHostUrl: 'https://sonar.example.org' }),
};

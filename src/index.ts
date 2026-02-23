import { Context, Logger, Schema } from 'koishi'
import { join, resolve } from 'path'
import * as fs from 'fs'

const logger = new Logger('wardrobe')

export interface TokenResponse {
  access: string;
  refresh: string;
}

export interface Config {
  imgDir: string,
  keyPath: string,
  apiEndpoint: string,
}

export const inject = {
  required: ['database', 'cache'],
  optional: [],
}

export const Config: Schema<Config> = Schema.object({
  imgDir: Schema.string().default('./data/images').description('图片存储目录。'),
  keyPath: Schema.string().default('./data/wardrobe_key.json').description('授权密钥文件路径。'),
  apiEndpoint: Schema.string().default('https://api.example.com').description('API 端点地址。'),
})

export const name = 'wardrobe'

const uploadPicture = async (imgurl: string, token: string, date: string) => {
  if (!apiEndpoint) {
    throw new Error('API endpoint is not defined');
  }
  const formData = new FormData();
  const buffer = await (await fetch(imgurl)).arrayBuffer();
  const blob = new Blob([buffer]);
  const filename = 'image.png'; // Extract filename from URL or default
  formData.append('image', blob, filename);
  formData.append('date', date);
  formData.append('unprocessed', 'true');
  formData.append('title', '无标题');

  const response = await fetch(`${apiEndpoint}/api/image/new/`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
    },
    body: formData,
  });

  const json = await response.json();

  if (response.status === 400) {
    if (json.message === 'Image already exists') {
      return json;
    }
  }

  if (!response.ok) {
    throw new Error(`Failed to upload image: ${response.status} ${response.statusText}`);
  }

  return json;
}

const login = async (username: string, password: string): Promise<TokenResponse> => {
  if (!apiEndpoint) {
    throw new Error('API endpoint is not defined');
  }
  const response = await fetch(`${apiEndpoint}/api/token/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ username, password }),
  });

  if (!response.ok) {
    throw new Error(`Login failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json() as TokenResponse;
  return data;
}

const refreshToken = async (refreshToken: string): Promise<string> => {
  if (!apiEndpoint) {
    throw new Error('API endpoint is not defined');
  }
  const response = await fetch(`${apiEndpoint}/api/refresh/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ refresh: refreshToken }),
  });

  if (!response.ok) {
    throw new Error(`Token refresh failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  return data.access;
}

const checkTokenValidity = async (accessToken: string): Promise<boolean> => {
  if (!apiEndpoint) {
    throw new Error('API endpoint is not defined');
  }
  const response = await fetch(`${apiEndpoint}/auth/`, {
    headers: {
      'Authorization': `Bearer ${accessToken}`,
    },
  });

  return response.ok;
}

let apiEndpoint: string | undefined;
let password: string | undefined;
let username: string | undefined;
let token: TokenResponse | undefined;
let listenQueue: Array<{ status: string, group: string, user: string }> = [];

export async function apply(ctx: Context, config: Config) {
  apiEndpoint = config.apiEndpoint;
  const keyPath = config.keyPath;

  if (fs.existsSync(keyPath)) {
    const keyData = JSON.parse(fs.readFileSync(keyPath, 'utf-8'));
    username = keyData.username;
    password = keyData.password;
    logger.info('Loaded credentials from key file.');
  } else {
    logger.warn('Key file not found. Please ensure credentials are set up correctly.');
  }

  if (username && password) {
    token = await login(username, password);
    logger.info('Logged in and obtained token.');
  } else {
    logger.warn('Username or password is missing. Cannot log in.');
  }

  let recordDate = new Date().toISOString().split('T')[0];
  let lastUploadDate = new Date();

  ctx.command('wardrobe/upload', 'Upload an image to the wardrobe service').alias('上传图片')
    .action(async ({ session }, ...rest) => {
      if (!token) {
        return 'Not logged in. Please check your credentials.';
      }
      try {
        if (!await checkTokenValidity(token.access)) {
          logger.info('Access token expired, refreshing...');
          token.access = await refreshToken(token.refresh);
          logger.info('Token refreshed.');
        }
      } catch (error) {
        logger.error('Error checking token validity:', error);
        return 'Error checking token validity.';
      }
      let group: string
      if (session.guildId) {
        group = session.guildId
      } else {
        group = session.userId
      }
      listenQueue.push({ status: 'waiting', group: group, user: session.userId });
      if (new Date(Date.now() - 3 * 3600 * 1000).toISOString().split('T')[0] !== new Date(lastUploadDate.getTime() - 3 * 3600 * 1000).toISOString().split('T')[0]) {
        recordDate = new Date().toISOString().split('T')[0];
      }
      return 'waiting for image upload...';
    });

  ctx.command('wardrobe/batch', 'Batch upload images to the wardrobe service').alias('批量上传')
    .action(async ({ session }) => {
      if (!token) {
        return 'Not logged in. Please check your credentials.';
      }
      try {
        if (!await checkTokenValidity(token.access)) {
          logger.info('Access token expired, refreshing...');
          token.access = await refreshToken(token.refresh);
          logger.info('Token refreshed.');
        }
      } catch (error) {
        logger.error('Error checking token validity:', error);
        return 'Error checking token validity.';
      }
      let group: string
      if (session.guildId) {
        group = session.guildId
      } else {
        group = session.userId
      }

      const existing = listenQueue.find(l => l.group === group && l.user === session.userId);
      if (existing) {
        existing.status = 'batch_waiting';
      } else {
        listenQueue.push({ status: 'batch_waiting', group: group, user: session.userId });
      }
      return 'Batch upload started. Send images. Send "停止" to stop.';
    });

  ctx.command('wardrobe/login', 'Login to the wardrobe service').alias('登录服务')
    .action(async ({ session }, ...rest) => {
      if (fs.existsSync(keyPath)) {
        const keyData = JSON.parse(fs.readFileSync(keyPath, 'utf-8'));
        username = keyData.username;
        password = keyData.password;
        logger.info('Loaded credentials from key file.');
      } else {
        logger.warn('Key file not found. Please ensure credentials are set up correctly.');
        return 'Key file not found. Cannot log in.';
      }

      if (username && password) {
        token = await login(username, password);
        logger.info('Logged in and obtained token.');
        return 'Logged in successfully.';
      } else {
        logger.warn('Username or password is missing. Cannot log in.');
        return 'Username or password is missing. Cannot log in.';
      }
    }
    );

  ctx.command('wardrobe/setDate <date>', 'Set the date for image uploads (YYYY-MM-DD)').alias('设置日期')
    .action(async ({ session }, date) => {
      if (!date.match(/^\d{4}-\d{2}-\d{2}$/)) {
        return 'Invalid date format. Please use YYYY-MM-DD.';
      }
      recordDate = date;
      return `Date set to ${recordDate}`;
    });

  ctx.middleware(async (session, next) => {
    if (listenQueue.length > 0) {
      for (let listen of listenQueue) {
        if (((!session.guildId && listen.group == session.event.user.id) || session.guildId == listen.group) && session.event.user.id == listen.user) {
          if (listen.status == "waiting") {
            if (session.event.message.elements[0].type == "img") {
              listen.status = "processing"
              const src = session.event.message.elements[0].attrs.src
              try {
                try {
                  if (!await checkTokenValidity(token.access)) {
                    logger.info('Access token expired, refreshing...');
                    token.access = await refreshToken(token.refresh);
                    logger.info('Token refreshed.');
                  }
                } catch (error) {
                  logger.error('Error checking token validity:', error);
                  return 'Error checking token validity.';
                }
                const response = await uploadPicture(src, token!.access, recordDate);
                if (response.message === 'Image already exists') {
                  await session.send(`Image already exists: ${response.md5}`);
                  listen.status = "done";
                  return;
                }
                listen.status = "done";
                lastUploadDate = new Date();
                await session.send(`Image uploaded successfully: ${response.md5}`);
              } catch (error) {
                logger.error('Error uploading image:', error);
                listen.status = "error";
                await session.send('Error uploading image.');
              }
            }
          } else if (listen.status == "batch_waiting") {
            if (session.content === '停止' || session.content === 'stop' || session.content === 'Stop') {
              listen.status = "done";
              await session.send('Batch upload stopped.');
            } else if (session.event.message.elements[0].type == "img") {
              const src = session.event.message.elements[0].attrs.src
              try {
                try {
                  if (!await checkTokenValidity(token.access)) {
                    logger.info('Access token expired, refreshing...');
                    token.access = await refreshToken(token.refresh);
                    logger.info('Token refreshed.');
                  }
                } catch (error) {
                  logger.error('Error checking token validity:', error);
                  return 'Error checking token validity.';
                }
                const response = await uploadPicture(src, token!.access, recordDate);
                if (response.message === 'Image already existsd') {
                  await session.send(`Image already exists: ${response.md5}`);
                  return;
                }
                lastUploadDate = new Date();
                await session.send(`Image uploaded successfully: ${response.md5}`);
              } catch (error) {
                logger.error('Error uploading image:', error);
                await session.send('Error uploading image.');
              }
            }
          }
        }
      }
      listenQueue = listenQueue.filter(item => item.status != "done" && item.status != "error");
    }
    return next();
  });
}
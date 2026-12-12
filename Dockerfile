FROM node:20-alpine
WORKDIR /app
COPY 桌游/package.json ./
RUN npm install --omit=dev
COPY 桌游/ ./
EXPOSE 3000
CMD ["npm", "start"]

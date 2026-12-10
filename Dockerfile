FROM python:3.13-slim
RUN pip install --no-cache-dir gunicorn==23.0.0 && useradd --create-home app
WORKDIR /srv/nutritrack
COPY *.py demo_history.json ./
COPY static/ ./static/
RUN mkdir /srv/nutritrack/data && chown app /srv/nutritrack/data
USER app
ENV NUTRITRACK_DB=/srv/nutritrack/data/demo.sqlite3
EXPOSE 7860
CMD ["gunicorn","--bind","0.0.0.0:7860","--workers","1","--threads","4","app:application"]
